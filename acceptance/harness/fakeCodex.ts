import * as fs from 'node:fs';
import * as path from 'node:path';
import type { World } from './ouid';
import { tmpDir, until } from './ouid';

const LOGIN_SHELL = fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';

/**
 * `codex` as Ouijit runs it: `--version`, `login status`, `exec` for a title,
 * and `app-server`, JSON-RPC over stdio without the "jsonrpc" member, its
 * threads kept on disk so a later process resumes them.
 *
 * A turn's `$ ` lines run as command executions, each asking for approval
 * first where the prompt holds `#ask`. Its reply, `reply <n>` for the n-th
 * message of the thread followed by what the commands printed, streams at
 * once and the turn holds until the test releases it, or ends at once for
 * `#done`; `#fail` fails it. Messages steered into a held turn are taken in,
 * and answered, when it is released.
 */
const CODEX = String.raw`
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execSync } = require('child_process');
const dir = __DIR__;
const VERSION = '0.150.0';
const args = process.argv.slice(2);
const session = process.env.OUIJIT_SESSION_ID || 'none';
const log = (name, entry) => fs.appendFileSync(path.join(dir, name), JSON.stringify(entry) + '\n');
const ouijitEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('OUIJIT_')));
log('calls', { args, pid: process.pid, session, env: ouijitEnv });

if (args[0] === '--version') {
  console.log('codex-cli ' + VERSION);
  process.exit(0);
}
if (args[0] === 'login' && args[1] === 'status') {
  console.log('Logged in using ChatGPT');
  process.exit(0);
}
if (args[0] === 'exec') {
  const message = (args.at(-1).match(/<message>\n([\s\S]*?)\n<\/message>/) || [])[1] || '';
  console.log('About ' + message.split(/\s+/)[0]);
  process.exit(0);
}
if (args[0] !== 'app-server') {
  console.error("error: unrecognized subcommand '" + args[0] + "'");
  process.exit(2);
}

const MODELS = [
  { id: 'gpt-fake', model: 'gpt-fake', displayName: 'GPT Fake', description: 'Everyday work', hidden: false, isDefault: true,
    supportedReasoningEfforts: [
      { reasoningEffort: 'low', description: 'Fast responses with lighter reasoning' },
      { reasoningEffort: 'medium', description: 'Balances speed and reasoning depth' },
      { reasoningEffort: 'high', description: 'Greater reasoning depth' },
    ], defaultReasoningEffort: 'medium' },
  { id: 'gpt-fake-mini', model: 'gpt-fake-mini', displayName: 'GPT Fake Mini', description: 'Quick and cheap', hidden: false, isDefault: false,
    supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Fast responses with lighter reasoning' }], defaultReasoningEffort: 'low' },
  { id: 'gpt-fake-internal', model: 'gpt-fake-internal', displayName: 'Internal', description: '', hidden: true, isDefault: false,
    supportedReasoningEfforts: [], defaultReasoningEffort: 'low' },
];

const threads = path.join(dir, 'threads');
fs.mkdirSync(threads, { recursive: true });
const threadFile = (id) => path.join(threads, id + '.json');
const save = () => fs.writeFileSync(threadFile(thread.id), JSON.stringify(thread));
const load = (id) => JSON.parse(fs.readFileSync(threadFile(id), 'utf8'));

let thread = null, turn = null, nextId = 1;
const answers = new Map();
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const notify = (method, params) => send({ method, params });
const request = (method, params) => new Promise((resolve) => { const id = 'srv-' + nextId++; answers.set(id, resolve); send({ id, method, params }); });
const textOf = (input) => input.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
const now = () => Math.floor(Date.now() / 1000);

function view(withTurns) {
  const first = thread.turns.flatMap((t) => t.items).find((item) => item.type === 'userMessage');
  return { id: thread.id, sessionId: thread.id, forkedFromId: thread.forkedFrom || null, preview: first ? textOf(first.content) : '',
    ephemeral: false, modelProvider: 'openai', createdAt: thread.createdAt, updatedAt: now(), status: { type: turn ? 'active' : 'idle' },
    path: path.join(dir, 'threads', thread.id + '.json'), cwd: thread.cwd, cliVersion: VERSION, source: 'vscode', name: null,
    turns: withTurns ? thread.turns.map((t) => ({ id: t.id, items: t.items, itemsView: 'full', status: t.status, error: t.error || null })) : [] };
}

function opened(withTurns) {
  return { thread: view(withTurns), model: 'gpt-fake', modelProvider: 'openai', cwd: thread.cwd, approvalPolicy: 'on-request',
    sandbox: { type: 'readOnly', networkAccess: false }, reasoningEffort: null };
}

const turnView = (status, error) => ({ id: turn.id, items: [], itemsView: 'notLoaded', status, error: error || null, startedAt: turn.startedAt });
const item = (method, value) => notify(method, { item: value, threadId: thread.id, turnId: turn.id });
const messages = () => thread.turns.flatMap((t) => t.items).filter((i) => i.type === 'userMessage').length;

function keep(value) {
  const at = turn.record.items.findIndex((i) => i.id === value.id);
  if (at === -1) turn.record.items.push(value); else turn.record.items[at] = value;
  save();
}

function userMessage(clientId, text) {
  const value = { type: 'userMessage', id: 'item-' + crypto.randomUUID(), clientId, content: [{ type: 'text', text, text_elements: [] }] };
  item('item/started', value);
  keep(value);
  item('item/completed', value);
}

function openMessage(text) {
  const value = { type: 'agentMessage', id: 'msg_' + crypto.randomUUID().replace(/-/g, ''), text: '', phase: 'final_answer' };
  item('item/started', value);
  turn.message = value;
  for (const delta of text.match(/[\s\S]{1,8}/g) || []) {
    value.text += delta;
    notify('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: value.id, delta });
  }
}

function closeMessage() {
  if (!turn.message) return;
  keep(turn.message);
  item('item/completed', turn.message);
  turn.message = null;
}

async function runCommands(text, asks) {
  let output = '';
  for (const line of text.split('\n').filter((l) => l.startsWith('$ '))) {
    const command = line.slice(2);
    const value = { type: 'commandExecution', id: 'exec-' + crypto.randomUUID(), command: "/bin/zsh -lc '" + command.replace(/'/g, "'\\''") + "'",
      cwd: thread.cwd, status: 'inProgress', commandActions: [{ type: 'unknown', command }], aggregatedOutput: null, exitCode: null };
    const mine = turn;
    item('item/started', value);
    if (asks) {
      const answer = await request('item/commandExecution/requestApproval',
        { threadId: thread.id, turnId: turn.id, itemId: value.id, reason: 'Run ' + command + '?', command: value.command, cwd: thread.cwd });
      log('approvals', { session, command, decision: answer.decision });
      if (turn !== mine) return null;
      if (answer.decision !== 'accept' && answer.decision !== 'acceptForSession') {
        Object.assign(value, { status: 'declined' });
        keep(value);
        item('item/completed', value);
        output += '\n[declined] ' + command;
        continue;
      }
    }
    let printed, exitCode = 0;
    try { printed = execSync(command, { cwd: thread.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) { exitCode = error.status || 1; printed = String(error.stderr || error.stdout); }
    notify('item/commandExecution/outputDelta', { threadId: thread.id, turnId: turn.id, itemId: value.id, delta: printed });
    Object.assign(value, { status: exitCode === 0 ? 'completed' : 'failed', aggregatedOutput: printed, exitCode });
    keep(value);
    item('item/completed', value);
    output += '\n' + (exitCode === 0 ? '' : '[exit ' + exitCode + '] ') + printed.trim();
  }
  return output;
}

function endTurn(status, error) {
  clearInterval(turn.timer);
  closeMessage();
  turn.record.status = status;
  if (error) turn.record.error = error;
  save();
  notify('thread/tokenUsage/updated', { threadId: thread.id, turnId: turn.id, tokenUsage: {
    total: { totalTokens: 1000 * messages() }, last: { totalTokens: 1000 * messages() }, modelContextWindow: 258400 } });
  const ended = turnView(status, error);
  turn = null;
  notify('thread/status/changed', { threadId: thread.id, status: { type: 'idle' } });
  notify('turn/completed', { threadId: thread.id, turn: { ...ended, completedAt: now() } });
}

function released() {
  for (const name of ['release-' + session, 'release']) {
    try { fs.rmSync(path.join(dir, name)); return true; } catch {}
  }
  return false;
}

function release() {
  closeMessage();
  for (const steer of turn.steers) {
    userMessage(steer.clientId, steer.text);
    openMessage('reply ' + messages());
    closeMessage();
  }
  endTurn('completed');
}

function beginTurn() {
  turn = { id: crypto.randomUUID(), startedAt: now(), steers: [], message: null, record: { id: '', items: [], status: 'inProgress' } };
  turn.record.id = turn.id;
  thread.turns.push(turn.record);
  save();
  notify('thread/status/changed', { threadId: thread.id, status: { type: 'active', activeFlags: [] } });
  notify('turn/started', { threadId: thread.id, turn: turnView('inProgress') });
}

async function startTurn(id, params) {
  const text = textOf(params.input);
  log('received', { session, thread: thread.id, method: 'turn/start', text, model: params.model, effort: params.effort,
    approvalPolicy: params.approvalPolicy, sandboxPolicy: params.sandboxPolicy });
  beginTurn();
  const mine = turn;
  send({ id, result: { turn: turnView('inProgress') } });
  userMessage(params.clientUserMessageId, text);
  const output = await runCommands(text, text.includes('#ask'));
  if (output === null || turn !== mine) return;
  if (text.includes('#fail')) return endTurn('failed', { message: 'The fake failed this turn', codexErrorInfo: null });
  openMessage('reply ' + messages() + output);
  if (text.includes('#done')) return release();
  turn.timer = setInterval(() => { if (turn === mine && released()) release(); }, 20);
}

function handle(id, method, params) {
  log('requests', { pid: process.pid, session, method, params });
  const fail = (message) => send({ id, error: { code: -32600, message } });
  switch (method) {
    case 'initialize':
      return send({ id, result: { userAgent: 'ouijit/' + VERSION, codexHome: path.join(process.env.HOME, '.codex'), platformFamily: 'unix', platformOs: 'macos' } });
    case 'thread/start':
      thread = { id: crypto.randomUUID(), cwd: params.cwd, createdAt: now(), instructions: params.developerInstructions, turns: [] };
      save();
      send({ id, result: opened(false) });
      return notify('thread/started', { thread: view(false) });
    case 'thread/resume':
    case 'thread/fork': {
      if (!fs.existsSync(threadFile(params.threadId))) return fail('no rollout found for thread id ' + params.threadId);
      thread = { ...load(params.threadId), cwd: params.cwd || load(params.threadId).cwd };
      if (method === 'thread/fork') thread = { ...thread, id: crypto.randomUUID(), forkedFrom: params.threadId, createdAt: now() };
      save();
      send({ id, result: opened(true) });
      return method === 'thread/fork' ? notify('thread/started', { thread: view(false) }) : undefined;
    }
    case 'thread/read':
      if (!thread || thread.id !== params.threadId) {
        if (!fs.existsSync(threadFile(params.threadId))) return fail('no rollout found for thread id ' + params.threadId);
        return send({ id, result: { thread: { ...load(params.threadId), turns: load(params.threadId).turns } } });
      }
      return send({ id, result: { thread: view(params.includeTurns) } });
    case 'model/list':
      return send({ id, result: { data: MODELS, nextCursor: null } });
    case 'config/read':
      return send({ id, result: { config: { mcp_servers: {} }, origins: {}, layers: [
        { name: { type: 'user', file: path.join(process.env.HOME, '.codex', 'config.toml') }, version: '1', config: { mcp_servers: {} }, disabledReason: null }] } });
    case 'mcpServerStatus/list':
      return send({ id, result: { data: [], nextCursor: null } });
    case 'turn/start':
      if (!thread || params.threadId !== thread.id) return fail('thread not found: ' + params.threadId);
      if (turn) return fail('a turn is already in progress');
      return startTurn(id, params);
    case 'turn/steer': {
      if (!turn) return fail('no active turn to steer');
      if (params.expectedTurnId !== turn.id) return fail('expected turn ' + params.expectedTurnId + ' but ' + turn.id + ' is active');
      const text = textOf(params.input);
      log('received', { session, thread: thread.id, method: 'turn/steer', text });
      turn.steers.push({ clientId: params.clientUserMessageId, text });
      return send({ id, result: { turnId: turn.id } });
    }
    case 'turn/interrupt':
      if (!turn || params.turnId !== turn.id) return fail('no active turn to interrupt');
      send({ id, result: {} });
      return endTurn('interrupted');
    case 'thread/compact/start': {
      if (turn) return fail('a turn is already in progress');
      send({ id, result: {} });
      beginTurn();
      const value = { type: 'contextCompaction', id: 'item-' + crypto.randomUUID() };
      item('item/started', value);
      keep(value);
      item('item/completed', value);
      return endTurn('completed');
    }
    default:
      return send({ id, error: { code: -32601, message: 'method not found: ' + method } });
  }
}

const rl = require('readline').createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method && message.id !== undefined) handle(message.id, message.method, message.params || {});
  else if (message.method) log('requests', { pid: process.pid, session, method: message.method });
  else if (answers.has(message.id)) {
    const resolve = answers.get(message.id);
    answers.delete(message.id);
    resolve(message.result || { decision: 'cancel' });
  }
});
rl.on('close', () => process.exit(0));
`;

export interface CodexCall {
  args: string[];
  pid: number;
  session: string;
  env: Record<string, string>;
}

export interface CodexRequest {
  pid: number;
  session: string;
  method: string;
  params?: Record<string, unknown>;
}

export interface CodexMessage {
  session: string;
  thread: string;
  method: 'turn/start' | 'turn/steer';
  text: string;
  model?: string;
  effort?: string;
  approvalPolicy?: string;
  sandboxPolicy?: { type: string };
}

export interface FakeCodex {
  /** What `startOuid` needs for the world's login shell to put the fake on PATH. */
  env: Record<string, string>;
  /** Every time `codex` ran, with its arguments and OUIJIT_ environment. */
  calls(): CodexCall[];
  /** Requests and notifications app-server received, oldest first. */
  requests(method?: string): CodexRequest[];
  /** Each message a turn started with or was steered with, oldest first; only `session`'s where given. */
  received(session?: string): CodexMessage[];
  approvals(): Array<{ session: string; command: string; decision: string }>;
  /** Ends the turn held now in `session`, or in whichever chat sees it first. */
  release(session?: string): void;
  waitFor(match: (message: CodexMessage) => boolean, timeoutMs?: number): Promise<CodexMessage>;
}

/** Puts the fake `codex` first on the PATH the world's login shell builds, as a user's profile would. */
export function installFakeCodex(world: World): FakeCodex {
  const dir = tmpDir('ouid-fake-codex-');
  const bin = path.join(world.home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}\n${CODEX.replace('__DIR__', JSON.stringify(dir))}`, {
    mode: 0o755,
  });
  const rc = 'export PATH="$HOME/.local/bin:$PATH"\n';
  for (const file of ['.zprofile', '.zshrc', '.bash_profile', '.bashrc'])
    fs.writeFileSync(path.join(world.home, file), rc);
  const lines = <T>(name: string): T[] => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  };
  const codex: FakeCodex = {
    env: { SHELL: LOGIN_SHELL, ZDOTDIR: world.home },
    calls: () => lines('calls'),
    requests: (method) => lines<CodexRequest>('requests').filter((r) => !method || r.method === method),
    received: (session) => lines<CodexMessage>('received').filter((m) => !session || m.session === session),
    approvals: () => lines('approvals'),
    release(session) {
      fs.writeFileSync(path.join(dir, session ? `release-${session}` : 'release'), '');
    },
    waitFor: (match, timeoutMs) =>
      until('codex was given a matching message', () => codex.received().find(match), timeoutMs),
  };
  return codex;
}
