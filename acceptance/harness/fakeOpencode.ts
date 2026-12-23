import * as fs from 'node:fs';
import * as path from 'node:path';
import type { World } from './ouid';
import { tmpDir, until } from './ouid';

/**
 * opencode 2 as `opencode serve --stdio` has it: an HTTP API under `/api`
 * behind basic auth as `opencode:$OPENCODE_PASSWORD`, its address printed as
 * a JSON line on stdout, and what happens told on the `/api/event` stream.
 * Sessions are kept in files, as opencode keeps them in its database, so a
 * later process resumes one.
 *
 * Each message the agent takes in is written to `received` with the chat it
 * serves (OUIJIT_SESSION_ID). A message sent while it works waits in the
 * session's inbox: a steered one is taken in when the step ends, a queued one
 * starts the next turn. Lines starting `$ ` run as bash tool calls, their
 * output in the reply; `#ask` first asks permission to run them. A step ends
 * once the test releases it, or at once for a message holding `#done`.
 */
const AGENT = `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), http = require('http'), { execSync } = require('child_process');
const dir = __DIR__;
const NL = String.fromCharCode(10);
const chat = process.env.OUIJIT_SESSION_ID || 'none';
const log = (name, entry) => fs.appendFileSync(path.join(dir, name), JSON.stringify(entry) + NL);
const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('2.1.4' + NL); process.exit(0); }
if (args[0] === 'run') { log('oneshots', { prompt: args[1] }); process.stdout.write('Fake title' + NL); process.exit(0); }
if (args[0] !== 'serve') { process.stderr.write('fake opencode: no command ' + args.join(' ') + NL); process.exit(1); }
const flag = (name) => args[args.indexOf(name) + 1];
const password = process.env.OPENCODE_PASSWORD;
log('started', { session: chat, pid: process.pid, args, cwd: process.cwd(), password: !!password, config: process.env.OPENCODE_CONFIG_CONTENT || null,
  env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('OUIJIT_'))) });

const sessionsDir = path.join(dir, 'sessions');
fs.mkdirSync(sessionsDir, { recursive: true });
const load = (id) => { try { return JSON.parse(fs.readFileSync(path.join(sessionsDir, id + '.json'), 'utf8')); } catch { return null; } };
const save = (s) => fs.writeFileSync(path.join(sessionsDir, s.id + '.json'), JSON.stringify(s));
const newId = (prefix) => prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const MODELS = [
  { id: 'alpha', providerID: 'fake', name: 'Alpha', limit: { context: 200000 }, variants: [{ id: 'low' }, { id: 'high' }] },
  { id: 'beta', providerID: 'fake', name: 'Beta', limit: { context: 100000 }, variants: [] },
  { id: 'gamma', providerID: 'fake', name: 'Gamma', enabled: false, variants: [] },
];
const COMMANDS = [{ name: 'review', description: 'Review the changes' }];

const subscribers = new Set();
let backlog = [];
function emit(type, data) {
  const frame = 'data: ' + JSON.stringify({ type, data }) + NL + NL;
  if (subscribers.size === 0) backlog.push(frame);
  for (const res of subscribers) res.write(frame);
}

const live = new Map();
let replies = 0;
const state = (id) => { if (!live.has(id)) live.set(id, { turn: null, inbox: [] }); return live.get(id); };

function released() {
  for (const name of ['release-' + chat, 'release']) {
    try { fs.rmSync(path.join(dir, name)); return true; } catch {}
  }
  return false;
}

function takeIn(id, message) {
  const s = load(id);
  s.messages.push({ id: message.id, type: 'user', text: message.text, time: { created: Date.now() } });
  save(s);
  log('received', { session: chat, text: message.text, delivery: message.delivery || 'prompt', model: s.model });
  emit('session.inbox.delivered', { sessionID: id, inboxID: message.id });
}

function startTurn(id, message, turn = { wait: null, permission: null }) {
  state(id).turn = turn;
  emit('session.execution.started', { sessionID: id });
  takeIn(id, message);
  step(id, turn, [message.text]);
}

function step(id, turn, texts) {
  const s = load(id);
  emit('session.step.started', { sessionID: id, model: s.model });
  const text = texts.join(NL);
  const commands = text.split(NL).filter((line) => line.startsWith('$ ')).map((line) => line.slice(2));
  const run = () => {
    let output = '';
    for (const command of commands) {
      const callId = newId('call');
      emit('session.tool.input.started', { sessionID: id, id: callId, name: 'bash' });
      emit('session.tool.called', { sessionID: id, id: callId, name: 'bash', input: { command } });
      try {
        const out = execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        output += NL + out;
        emit('session.tool.success', { sessionID: id, id: callId, content: [{ type: 'text', text: out }] });
      } catch (error) {
        const out = '[exit ' + error.status + '] ' + String(error.stderr || error.stdout).trim();
        output += NL + out;
        emit('session.tool.failed', { sessionID: id, id: callId, error: { message: out } });
      }
    }
    turn.output = output;
    if (text.includes('#done')) return endStep(id, turn);
    turn.wait = setInterval(() => { if (released()) endStep(id, turn); }, 20);
  };
  if (!text.includes('#ask')) return run();
  const permissionId = newId('per');
  turn.permission = { id: permissionId, resolve: (decision) => {
    turn.permission = null;
    turn.decision = decision;
    if (decision === 'reject') { turn.output = NL + 'permission rejected'; return endStep(id, turn); }
    run();
  } };
  emit('permission.asked', { id: permissionId, sessionID: id, action: 'bash', resources: commands });
}

function endStep(id, turn) {
  if (state(id).turn !== turn) return;
  clearInterval(turn.wait);
  turn.wait = null;
  const messageId = newId('msg');
  const reply = 'reply ' + ++replies + (turn.decision && turn.decision !== 'reject' ? ' (permission ' + turn.decision + ')' : '') + (turn.output || '');
  turn.decision = undefined;
  emit('session.text.started', { sessionID: id, assistantMessageID: messageId, ordinal: 0 });
  emit('session.text.delta', { sessionID: id, assistantMessageID: messageId, ordinal: 0, delta: reply });
  emit('session.text.ended', { sessionID: id, assistantMessageID: messageId, ordinal: 0, text: reply });
  const s = load(id);
  s.messages.push({ id: messageId, type: 'assistant', content: [{ type: 'text', text: reply }], time: { created: Date.now() } });
  save(s);
  emit('session.step.ended', { sessionID: id, tokens: { input: 1000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } } });
  const { inbox } = state(id);
  const steered = [];
  while (inbox[0] && inbox[0].delivery === 'steer') steered.push(inbox.shift());
  if (steered.length) {
    for (const message of steered) takeIn(id, message);
    return step(id, turn, steered.map((message) => message.text));
  }
  endTurn(id, 'session.execution.succeeded');
}

function endTurn(id, event) {
  const st = state(id);
  st.turn = null;
  emit(event, { sessionID: id });
  const next = st.inbox.shift();
  if (next) startTurn(id, next);
}

function interrupt(id) {
  const turn = state(id).turn;
  if (!turn) return;
  clearInterval(turn.wait);
  endTurn(id, 'session.execution.interrupted');
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

function sessionInfo(s) {
  return { id: s.id, title: s.title, location: { directory: s.directory }, model: s.model, parentID: s.parentID };
}

function create(directory, from) {
  const s = { id: newId('ses'), title: 'New session', directory, model: from ? from.model : { id: 'alpha', providerID: 'fake' },
    messages: from ? from.messages.slice() : [], instructions: {}, parentID: from ? from.id : undefined };
  save(s);
  return s;
}

function prompt(id, message) {
  const st = state(id);
  if (st.turn) return st.inbox.push({ ...message, delivery: message.delivery || 'queue' });
  const turn = { wait: null, permission: null };
  st.turn = turn;
  setImmediate(() => startTurn(id, message, turn));
}

function route(req, res, body) {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  log('requests', { session: chat, method: req.method, path: url.pathname, query: url.search, body });
  const key = req.method + ' /' + parts.map((part, i) => (parts[i - 1] === 'session' || parts[i - 1] === 'permission' || parts[i - 1] === 'entries') ? ':' : part).join('/');
  const id = parts[1] === 'session' ? parts[2] : parts[2] === 'session' ? parts[3] : null;
  const s = id ? load(id) : null;
  switch (key) {
    case 'GET /api/event':
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(': connected' + NL + NL);
      subscribers.add(res);
      for (const frame of backlog) res.write(frame);
      backlog = [];
      res.on('close', () => subscribers.delete(res));
      return;
    case 'POST /api/session':
      return send(res, 200, { data: sessionInfo(create((body.location && body.location.directory) || process.cwd())) });
    case 'GET /api/model':
      return send(res, 200, { data: MODELS });
    case 'GET /api/command':
      return send(res, 200, { data: COMMANDS });
    case 'GET /api/mcp':
      return send(res, 200, { data: [] });
    case 'GET /api/config':
      return send(res, 200, []);
  }
  if (!s) return send(res, 404, { error: 'no such session' });
  switch (key) {
    case 'GET /api/session/:':
      return send(res, 200, { data: sessionInfo(s) });
    case 'POST /api/session/:/move':
      s.directory = body.directory;
      save(s);
      return send(res, 200, { data: sessionInfo(s) });
    case 'POST /api/session/:/fork':
      return send(res, 200, { data: sessionInfo(create(s.directory, s)) });
    case 'PUT /api/experimental/session/:/instructions/entries/:':
      s.instructions[parts[6]] = body.value;
      save(s);
      return send(res, 200, { data: true });
    case 'GET /api/session/:/message': {
      const cursor = url.searchParams.get('cursor');
      if (cursor && url.searchParams.get('order')) return send(res, 400, { error: 'cursor and order together' });
      const limit = Math.min(Number(url.searchParams.get('limit') || 200), 200);
      const start = cursor ? Number(cursor) : 0;
      const page = s.messages.slice(start, start + limit);
      return send(res, 200, { data: page, cursor: { next: start + limit < s.messages.length ? String(start + limit) : null } });
    }
    case 'POST /api/session/:/prompt':
    case 'POST /api/session/:/command': {
      const text = key.endsWith('command') ? '/' + body.name + (body.text ? ' ' + body.text : '') : String(body.text || '');
      const message = { id: newId('msg'), text, delivery: body.delivery };
      prompt(s.id, message);
      return send(res, 200, { data: { id: message.id } });
    }
    case 'POST /api/session/:/interrupt':
      setImmediate(() => interrupt(s.id));
      return send(res, 200, { data: true });
    case 'POST /api/session/:/model':
      s.model = body.model;
      save(s);
      return send(res, 200, { data: true });
    case 'POST /api/session/:/permission/:/reply': {
      const turn = state(s.id).turn;
      if (!turn || !turn.permission || turn.permission.id !== parts[4]) return send(res, 404, { error: 'no such permission' });
      log('permissions', { session: chat, decision: body.decision, message: body.message || null });
      const resolve = turn.permission.resolve;
      setImmediate(() => resolve(body.decision));
      return send(res, 200, { data: true });
    }
    case 'POST /api/session/:/compact':
      setImmediate(() => emit('session.compaction.ended', { sessionID: s.id }));
      return send(res, 200, { data: true });
  }
  send(res, 404, { error: 'no route ' + key });
}

const server = http.createServer((req, res) => {
  if (req.headers.authorization !== 'Basic ' + Buffer.from('opencode:' + password).toString('base64')) return send(res, 401, { error: 'unauthorized' });
  let raw = '';
  req.on('data', (chunk) => (raw += chunk));
  req.on('end', () => {
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return send(res, 400, { error: 'bad json' }); }
    route(req, res, body);
  });
});
server.listen(Number(flag('--port')), flag('--hostname'), () => {
  process.stdout.write(JSON.stringify({ url: 'http://' + flag('--hostname') + ':' + server.address().port }) + NL);
});
process.stdin.on('end', () => process.exit(0));
process.stdin.resume();
`;

export interface OpencodeReceived {
  session: string;
  text: string;
  delivery: 'prompt' | 'steer' | 'queue';
  model: { id: string; providerID: string; variant?: string };
}

export interface OpencodeRequest {
  session: string;
  method: string;
  path: string;
  query: string;
  body: Record<string, unknown>;
}

export interface FakeOpencode {
  dir: string;
  /** For `startOuid`: PATH with the fake first, in case the server takes it from its own environment. */
  env: Record<string, string>;
  /** Messages the agent took in, oldest first; only `session`'s where given. */
  received(session?: string): OpencodeReceived[];
  /** Each `opencode serve` started: its argv, cwd, whether it was given a password, and its OUIJIT_ environment. */
  started(): Array<{ session: string; args: string[]; cwd: string; password: boolean; env: Record<string, string> }>;
  /** Every API request the server was sent, oldest first. */
  requests(): OpencodeRequest[];
  permissions(): Array<{ session: string; decision: string; message: string | null }>;
  /** Ends the step running now in `session`, or in whichever chat sees it first. */
  release(session?: string): void;
  waitForPrompt(match: (prompt: OpencodeReceived) => boolean, timeoutMs?: number): Promise<OpencodeReceived>;
}

/**
 * Puts the fake `opencode` on the PATH of `world`'s login shell, which is
 * where the server finds agents: call it before the server starts.
 */
export function fakeOpencode(world: World): FakeOpencode {
  const dir = tmpDir('ouid-fake-opencode-');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'opencode'), AGENT.replace('__DIR__', JSON.stringify(dir)), { mode: 0o755 });
  for (const rc of ['.zshrc', '.bashrc', '.bash_profile']) {
    fs.appendFileSync(path.join(world.home, rc), `export PATH="${bin}:$PATH"\n`);
  }
  const lines = <T>(name: string): T[] => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  };
  const agent: FakeOpencode = {
    dir,
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` },
    received: (session) =>
      lines<OpencodeReceived>('received').filter((prompt) => !session || prompt.session === session),
    started: () => lines('started'),
    requests: () => lines('requests'),
    permissions: () => lines('permissions'),
    release(session) {
      fs.writeFileSync(path.join(dir, session ? `release-${session}` : 'release'), '');
    },
    waitForPrompt: (match, timeoutMs) =>
      until('opencode was given a matching message', () => agent.received().find(match), timeoutMs),
  };
  return agent;
}
