import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Ouid } from './ouid';
import { tmpDir, until } from './ouid';

/**
 * An ACP agent, as the protocol has it, with neither steering nor a queue of
 * its own. Each prompt is written to `received` with the chat it came from
 * (OUIJIT_SESSION_ID). Lines of a prompt that start `$ ` run in a shell with
 * the agent's environment, so it can drive the `ouijit` CLI as a real agent
 * would, and their output goes into its reply. A turn ends once the test
 * releases it, or at once for a prompt holding `#done`.
 */
const AGENT = `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const dir = __DIR__;
const session = process.env.OUIJIT_SESSION_ID || 'none';
fs.appendFileSync(path.join(dir, 'started'), JSON.stringify({ session, pid: process.pid, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('OUIJIT_'))) }) + '\\n');
let pending = null, turn = 0;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
function finish(stopReason) {
  if (!pending) return;
  const { id, n, timer, output } = pending;
  clearInterval(timer);
  pending = null;
  send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply ' + n + output } } } });
  send({ id, result: { stopReason } });
}
function released() {
  for (const name of ['release-' + session, 'release']) {
    const file = path.join(dir, name);
    try { fs.rmSync(file); return true; } catch {}
  }
  return false;
}
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 's' } });
  else if (message.method === 'session/prompt') {
    const text = message.params.prompt.filter((block) => block.type === 'text').map((block) => block.text).join('');
    fs.appendFileSync(path.join(dir, 'received'), JSON.stringify({ session, text }) + '\\n');
    let output = '';
    for (const command of text.split('\\n').filter((l) => l.startsWith('$ ')).map((l) => l.slice(2))) {
      try { output += '\\n' + execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
      catch (error) { output += '\\n[exit ' + error.status + '] ' + String(error.stderr || error.stdout).trim(); }
    }
    pending = { id: message.id, n: ++turn, output };
    if (text.includes('#done')) return finish('end_turn');
    pending.timer = setInterval(() => { if (released()) finish('end_turn'); }, 20);
  } else if (message.method === 'session/cancel') finish('cancelled');
  else if (message.id !== undefined && message.method) send({ id: message.id, result: {} });
});
`;

export interface Received {
  session: string;
  text: string;
}

export interface FakeAcpAgent {
  /** What `chat:acpCommand` is set to. */
  command: string;
  dir: string;
  /** Prompts given to the agent, oldest first; only `session`'s where given. */
  received(session?: string): Received[];
  /** Each agent process started: the chat it serves and its OUIJIT_ environment. */
  started(): Array<{ session: string; pid: number; env: Record<string, string> }>;
  /** Ends the turn running now in `session`, or in whichever chat sees it first. */
  release(session?: string): void;
  waitForPrompt(match: (prompt: Received) => boolean, timeoutMs?: number): Promise<Received>;
}

/** Writes the fake agent and makes it the one every `acp` chat on `ouid` runs. */
export async function useFakeAcpAgent(ouid: Ouid): Promise<FakeAcpAgent> {
  const dir = tmpDir('ouid-fake-acp-');
  const script = path.join(dir, 'agent');
  fs.writeFileSync(script, AGENT.replace('__DIR__', JSON.stringify(dir)), { mode: 0o755 });
  const lines = <T>(name: string): T[] => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  };
  const agent: FakeAcpAgent = {
    command: script,
    dir,
    received: (session) => lines<Received>('received').filter((prompt) => !session || prompt.session === session),
    started: () => lines('started'),
    release(session) {
      fs.writeFileSync(path.join(dir, session ? `release-${session}` : 'release'), '');
    },
    waitForPrompt: (match, timeoutMs) =>
      until('the agent was given a matching prompt', () => agent.received().find(match), timeoutMs),
  };
  const set = await ouid.call<{ success: boolean }>('settings:set-global', 'chat:acpCommand', script);
  if (!set.success) throw new Error('could not set chat:acpCommand');
  return agent;
}
