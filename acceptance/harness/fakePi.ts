import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpDir, until } from './ouid';

/**
 * A `pi` binary speaking pi's RPC mode (`pi --mode rpc`) as pi 1.7 does: one
 * JSON command per stdin line answered by a `response`, and the agent's events
 * on stdout. Sessions live where pi keeps them, under
 * `$HOME/.pi/agent/sessions`, one JSONL file each, so `--session <file>`,
 * `--session-id` and `--fork` resume and branch them as pi would.
 *
 * Each prompt is written to `received` with the chat it came from
 * (OUIJIT_SESSION_ID). Its `$ ` lines are bash tool calls, run with the
 * agent's environment; under `--extension` the approval gate in that file is
 * asked first, through an extension dialog, as pi runs it. The reply streams
 * `reply ` and holds until the test releases it, or ends at once for a prompt
 * holding `#done`. Messages sent mid-turn queue as steering or follow-ups,
 * and pi takes each in, steering first, once the reply before it ends.
 */
const PI = `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execSync } = require('child_process');
const dir = __DIR__;
const argv = process.argv.slice(2);
const flag = (name) => { const at = argv.indexOf(name); return at === -1 ? undefined : argv[at + 1]; };
const log = (name, entry) => fs.appendFileSync(path.join(dir, name), JSON.stringify(entry) + '\\n');
const chat = process.env.OUIJIT_SESSION_ID || 'none';

if (argv[0] === '--version') { console.log('1.7.0'); process.exit(0); }
if (argv[0] === 'mcp' && argv[1] === 'list') { console.log(JSON.stringify({ servers: [], errors: [] }, null, 2)); process.exit(0); }
if (argv[0] === '-p') { log('oneShots', { argv }); console.log('Pi Named This'); process.exit(0); }
if (flag('--mode') !== 'rpc') { console.error('fake pi: only --mode rpc'); process.exit(2); }

const MODELS = [
  { provider: 'fake', id: 'large', name: 'Fake Large', reasoning: true, contextWindow: 200000 },
  { provider: 'fake', id: 'small', name: 'Fake Small', reasoning: false, contextWindow: 50000 },
];
const levels = () => (model.reasoning ? ['off', 'low', 'high'] : ['off']);
let model = MODELS[0], thinkingLevel = 'high';

const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(process.env.HOME, '.pi', 'agent');
const sessionsDir = process.env.PI_CODING_AGENT_SESSION_DIR || path.join(agentDir, 'sessions');
const folderFor = (cwd) => path.join(sessionsDir, '--' + cwd.replace(/^\\//, '').replace(/\\//g, '-') + '--');
let sessionId, sessionFile, messages = [], lastEntry = null;

function readSession(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\\n').filter(Boolean).map((line) => JSON.parse(line));
  return { header: lines[0], entries: lines.slice(1).filter((entry) => entry.type === 'message') };
}
function newSession(id, from = []) {
  sessionId = id;
  fs.mkdirSync(folderFor(process.cwd()), { recursive: true });
  sessionFile = path.join(folderFor(process.cwd()), new Date().toISOString().replace(/[:.]/g, '-') + '_' + id + '.jsonl');
  fs.writeFileSync(sessionFile, JSON.stringify({ type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd: process.cwd() }) + '\\n');
  messages = [];
  lastEntry = null;
  for (const entry of from) record(entry.message);
}
function openSession(file) {
  const { header, entries } = readSession(file);
  sessionId = header.id;
  sessionFile = file;
  messages = entries.map((entry) => entry.message);
  lastEntry = entries.length ? entries[entries.length - 1].id : null;
}
function findById(id) {
  const folder = folderFor(process.cwd());
  const name = fs.existsSync(folder) && fs.readdirSync(folder).find((entry) => entry.endsWith('_' + id + '.jsonl'));
  return name ? path.join(folder, name) : null;
}
function record(message) {
  const id = crypto.randomBytes(4).toString('hex');
  fs.appendFileSync(sessionFile, JSON.stringify({ type: 'message', id, parentId: lastEntry, timestamp: new Date().toISOString(), message }) + '\\n');
  lastEntry = id;
  messages.push(message);
}

const forkFrom = flag('--fork');
if (forkFrom) {
  const file = forkFrom.endsWith('.jsonl') ? forkFrom : findById(forkFrom);
  newSession(crypto.randomUUID(), file ? readSession(file).entries : []);
} else if (flag('--session')) openSession(flag('--session'));
else if (flag('--session-id') && findById(flag('--session-id'))) openSession(findById(flag('--session-id')));
else newSession(flag('--session-id') || crypto.randomUUID());

const extension = flag('--extension');
const gate = extension && /'([\\w-]+-gate:)'/.exec(fs.readFileSync(extension, 'utf8'));
const alwaysAllowed = new Set();
log('started', { chat, pid: process.pid, argv, cwd: process.cwd(), sessionId, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('OUIJIT_'))) });

const out = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
const respond = (id, command, data) => out({ id, type: 'response', command, success: true, ...(data !== undefined && { data }) });
const fail = (id, command, error) => out({ id, type: 'response', command, success: false, error });

let streaming = false, aborted = false, replies = 0, call = 0;
const steering = [], followUp = [], dialogs = new Map();
let onAbort = [];
const queueUpdate = () => out({ type: 'queue_update', steering: steering.map((m) => m.text), followUp: followUp.map((m) => m.text) });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function released() {
  for (const name of ['release-' + chat, 'release']) {
    try { fs.rmSync(path.join(dir, name)); return true; } catch {}
  }
  return false;
}
async function held() {
  while (!aborted) {
    if (released()) return true;
    await sleep(20);
  }
  return false;
}
function ask(request) {
  const id = crypto.randomUUID();
  out({ type: 'extension_ui_request', id, ...request });
  return new Promise((resolve) => {
    dialogs.set(id, resolve);
    onAbort.push(() => { if (dialogs.delete(id)) resolve({ cancelled: true }); });
  });
}
const assistant = (content, extra = {}) => ({ role: 'assistant', content, api: 'fake', provider: model.provider, model: model.id,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }, stopReason: 'pending', timestamp: Date.now(), ...extra });

function userTurn(message) {
  const user = { role: 'user', content: [{ type: 'text', text: message.text }], timestamp: Date.now() };
  out({ type: 'message_start', message: user });
  out({ type: 'message_end', message: user });
  record(user);
}

async function bash(command) {
  const id = 'call_' + process.pid + '_' + ++call;
  const args = { command };
  const start = assistant([]);
  out({ type: 'message_start', message: start });
  const toolCall = assistant([{ type: 'toolCall', id, name: 'bash', arguments: args }], { timestamp: start.timestamp, stopReason: 'toolUse', usage: { input: 20, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 25 } });
  out({ type: 'message_end', message: toolCall });
  record(toolCall);
  out({ type: 'tool_execution_start', toolCallId: id, toolName: 'bash', args });
  let text, isError = false;
  let allowed = true;
  if (gate && !alwaysAllowed.has('bash')) {
    const answer = await ask({ method: 'select', title: gate[1] + JSON.stringify({ toolCallId: id, title: 'bash: ' + command }), options: ['Allow', 'Always allow bash', 'Block'] });
    if (answer.value && answer.value.startsWith('Always')) alwaysAllowed.add('bash');
    allowed = answer.value === 'Allow' || alwaysAllowed.has('bash');
  }
  if (aborted) { text = 'Operation aborted'; isError = true; }
  else if (!allowed) { text = 'The user blocked this tool call.'; isError = true; }
  else {
    try { text = execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() || '(no output)'; }
    catch (error) { text = String(error.stderr || error.stdout).trim() + '\\n\\nCommand exited with code ' + error.status; isError = true; }
  }
  const result = { content: [{ type: 'text', text }], details: {} };
  out({ type: 'tool_execution_end', toolCallId: id, toolName: 'bash', result, isError });
  const toolResult = { role: 'toolResult', toolCallId: id, toolName: 'bash', content: result.content, details: {}, isError, timestamp: Date.now() };
  out({ type: 'message_start', message: toolResult });
  out({ type: 'message_end', message: toolResult });
  record(toolResult);
  out({ type: 'turn_end', message: toolCall });
  out({ type: 'turn_start' });
  return text;
}

async function reply(text) {
  let output = '';
  for (const command of text.split('\\n').filter((l) => l.startsWith('$ ')).map((l) => l.slice(2))) {
    const result = await bash(command);
    if (aborted) return;
    output += '\\n' + result;
  }
  const start = assistant([]);
  out({ type: 'message_start', message: start });
  out({ type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 0 } });
  out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'reply ' } });
  if (!text.includes('#done') && !(await held())) {
    const stopped = assistant([{ type: 'text', text: 'reply ' }], { timestamp: start.timestamp, stopReason: 'aborted' });
    out({ type: 'message_end', message: stopped });
    record(stopped);
    out({ type: 'turn_end', message: stopped });
    return;
  }
  const full = 'reply ' + ++replies + output;
  out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: full.slice(6) } });
  out({ type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex: 0, content: full } });
  const done = assistant([{ type: 'text', text: full }], { timestamp: start.timestamp, stopReason: 'stop', usage: { input: 100, output: 20, cacheRead: 30, cacheWrite: 0, totalTokens: 150 } });
  out({ type: 'message_end', message: done });
  record(done);
  out({ type: 'turn_end', message: done });
}

async function run(first) {
  streaming = true;
  aborted = false;
  out({ type: 'agent_start' });
  out({ type: 'turn_start' });
  let next = first;
  while (next) {
    userTurn(next);
    await reply(next.text);
    if (aborted) break;
    next = steering.shift() || followUp.shift();
    if (next) { queueUpdate(); out({ type: 'turn_start' }); }
  }
  out({ type: 'agent_end', messages });
  streaming = false;
  out({ type: 'agent_settled' });
  const waiting = onAbort;
  onAbort = [];
  for (const settle of waiting) settle();
}

function forkMessages() {
  return readSession(sessionFile).entries.filter((entry) => entry.message.role === 'user')
    .map((entry) => ({ entryId: entry.id, text: entry.message.content.map((part) => part.text).join('') }));
}

require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line);
  const { id, type } = command;
  log('commands', { chat, ...command });
  switch (type) {
    case 'get_state':
      return respond(id, type, { model, thinkingLevel, isStreaming: streaming, isCompacting: false, steeringMode: 'one-at-a-time', followUpMode: 'one-at-a-time', sessionFile, sessionId, autoCompactionEnabled: true, messageCount: messages.length, pendingMessageCount: steering.length + followUp.length });
    case 'get_messages':
      return respond(id, type, { messages });
    case 'get_available_models':
      return respond(id, type, { models: MODELS });
    case 'get_available_thinking_levels':
      return respond(id, type, { levels: levels() });
    case 'get_commands':
      return respond(id, type, { commands: [{ name: 'review', description: 'Review the working tree', source: 'prompt' }] });
    case 'set_model': {
      const found = MODELS.find((m) => m.provider === command.provider && m.id === command.modelId);
      if (!found) return fail(id, type, 'Model not found: ' + command.provider + '/' + command.modelId);
      model = found;
      if (!levels().includes(thinkingLevel)) thinkingLevel = 'off';
      return respond(id, type, model);
    }
    case 'set_thinking_level':
      thinkingLevel = command.level;
      return respond(id, type);
    case 'prompt': {
      const message = { text: command.message, images: (command.images || []).length };
      log('received', { chat, text: command.message, ...(command.streamingBehavior && { streamingBehavior: command.streamingBehavior }), ...(message.images && { images: message.images }) });
      if (!streaming) { respond(id, type); return void run(message); }
      if (!command.streamingBehavior) return fail(id, type, "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.");
      (command.streamingBehavior === 'steer' ? steering : followUp).push(message);
      queueUpdate();
      return respond(id, type);
    }
    case 'abort':
      if (!streaming) return respond(id, type);
      aborted = true;
      onAbort.push(() => respond(id, type));
      for (const cancel of onAbort.splice(0, onAbort.length - 1)) cancel();
      return;
    case 'extension_ui_response': {
      const resolve = dialogs.get(id);
      if (resolve) { dialogs.delete(id); resolve(command); }
      return;
    }
    case 'new_session':
      newSession(crypto.randomUUID());
      return respond(id, type, { cancelled: false });
    case 'get_fork_messages':
      return respond(id, type, { messages: forkMessages() });
    case 'fork': {
      const entries = readSession(sessionFile).entries;
      const at = entries.findIndex((entry) => entry.id === command.entryId);
      if (at === -1) return fail(id, type, 'Entry not found');
      const text = entries[at].message.content.map((part) => part.text).join('');
      newSession(crypto.randomUUID(), entries.slice(0, at));
      return respond(id, type, { text, cancelled: false });
    }
    default:
      return fail(id, type, 'Unknown command: ' + type);
  }
});
`;

export interface PiReceived {
  chat: string;
  text: string;
  streamingBehavior?: 'steer' | 'followUp';
  images?: number;
}

export interface PiStarted {
  chat: string;
  pid: number;
  argv: string[];
  cwd: string;
  sessionId: string;
  env: Record<string, string>;
}

export interface FakePi {
  dir: string;
  /** What an ouid has to be started with to run this `pi`, ahead of any real one. */
  env: Record<string, string>;
  /** Prompts given to pi, oldest first; only `chat`'s where given. */
  received(chat?: string): PiReceived[];
  /** Each `pi --mode rpc` started. */
  started(): PiStarted[];
  /** Every RPC command pi was sent, oldest first. */
  commands(chat?: string): Array<{ chat: string; type: string } & Record<string, unknown>>;
  /** Ends the reply streaming now in `chat`, or in whichever chat sees it first. */
  release(chat?: string): void;
  waitForPrompt(match: (prompt: PiReceived) => boolean, timeoutMs?: number): Promise<PiReceived>;
}

export function fakePi(): FakePi {
  const dir = tmpDir('ouid-fake-pi-');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'pi'), PI.replace('__DIR__', JSON.stringify(dir)), { mode: 0o755 });
  const lines = <T>(name: string): T[] => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  };
  const pi: FakePi = {
    dir,
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`, OUIJIT_E2E_STUB_AGENTS: '1' },
    received: (chat) => lines<PiReceived>('received').filter((prompt) => !chat || prompt.chat === chat),
    started: () => lines('started'),
    commands: (chat) => lines<{ chat: string; type: string }>('commands').filter((c) => !chat || c.chat === chat),
    release(chat) {
      fs.writeFileSync(path.join(dir, chat ? `release-${chat}` : 'release'), '');
    },
    waitForPrompt: (match, timeoutMs) =>
      until('pi was given a matching prompt', () => pi.received().find(match), timeoutMs),
  };
  return pi;
}
