import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { spawnAgentProcess } from '../../../agents';
import { chatHost } from '../../../chat/host';
import { onChatWanted, sessionSubject } from '../../../chat/wake';
import { _resetCacheForTesting, addProject, getChatRepo } from '../../../db';
import { rememberLiveChats } from '../../../ouid/drain';
import { recover, stopRecovering } from '../../../ouid/recovery';
import type { HostedSession } from '../../../chat/hostedSession';
import type { ChatNode } from '../../../chat/model';
import { writeFakeExecutable } from '../../fakeExecutable';

const originalPath = process.env.PATH;
const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-resume-')));

beforeAll(async () => {
  _resetCacheForTesting();
  await addProject(cwd);
  // Claude stands in as a process that never answers: what is under test is what ouid does around it.
  const bin = path.join(cwd, 'bin');
  fs.mkdirSync(bin);
  writeFakeExecutable(path.join(bin, 'claude'), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n');
  process.env.PATH = `${bin}:${originalPath}`;
  chatHost._setOptionsForTesting({
    spawnProcess: (_file, _args, dir, env) => spawnAgentProcess('/bin/sleep', ['60'], dir, env),
  });
});

afterAll(async () => {
  stopRecovering();
  await chatHost.stopAll();
  process.env.PATH = originalPath;
});

/** A step ouid had stored for a chat when it went down, still open. */
function storedOpen(id: string, open: ChatNode): void {
  getChatRepo().save(getChatRepo().get(id)!, [{ nodeId: open.id, position: 99, body: JSON.stringify(open) }], []);
}

/** Gone as a SIGKILL takes it: nothing more is written for it. */
function killedOutright(id: string): void {
  const sessions = (chatHost as unknown as { sessions: Map<string, HostedSession> }).sessions;
  const session = sessions.get(id)!;
  clearTimeout((session as unknown as { flushTimer: NodeJS.Timeout }).flushTimer);
  for (const proc of session.processes) proc.kill('SIGKILL');
  sessions.delete(id);
}

describe('chats ouid was running when it stopped', () => {
  test('come back on their conversations, even one opened the moment before ouid was killed, except one whose project was removed; one cut off mid-turn has its open step marked interrupted and its follower told, one whose turn had ended is not reported', async () => {
    const start = (id: string, projectPath = cwd) =>
      chatHost.start({ id, agent: 'claude', projectPath, cwd, eager: true });
    for (const id of ['pty-follower', 'pty-worker', 'pty-done-follower', 'pty-done']) await start(id);
    await start('pty-removed', path.join(cwd, 'removed'));
    getChatRepo().follow(sessionSubject('pty-worker'), 'pty-follower');
    getChatRepo().follow(sessionSubject('pty-done'), 'pty-done-follower');
    // Only the two followed chats' agents were running when ouid went down, the worker mid-turn.
    await chatHost.stop('pty-follower');
    await chatHost.stop('pty-done-follower');
    (chatHost as unknown as { sessions: Map<string, HostedSession> }).sessions
      .get('pty-worker')!
      .emit({ type: 'session', patch: { status: 'running' } });
    await start('pty-just-opened');
    rememberLiveChats();
    killedOutright('pty-just-opened');
    await chatHost.stopAll();

    // The worker went down mid-turn; the other's turn had ended, with a tool call its agent never closed.
    storedOpen('pty-worker', {
      id: 'cut-off',
      kind: 'subagent',
      createdAt: 0,
      title: 'Reading the repo',
      status: 'running',
    } as ChatNode);
    storedOpen('pty-done', {
      id: 'never-closed',
      kind: 'tool_call',
      createdAt: 0,
      name: 'Bash',
      status: 'running',
    } as unknown as ChatNode);

    const wanted: string[] = [];
    const stop = onChatWanted((id) => wanted.push(id));
    await recover(Promise.resolve()).all;
    stop();

    expect(chatHost.isLive('pty-worker')).toBe(true);
    expect(chatHost.isLive('pty-done')).toBe(true);
    expect(chatHost.isLive('pty-just-opened')).toBe(true);
    expect(chatHost.isLive('pty-follower')).toBe(false);
    expect(chatHost.isLive('pty-removed')).toBe(false);
    const node = chatHost.snapshot('pty-worker')!.nodes.find((n: ChatNode) => n.id === 'cut-off');
    expect(node).toMatchObject({ status: 'interrupted' });
    expect(wanted).toContain('pty-follower');
    expect(wanted).not.toContain('pty-done-follower');
  });
});

test('a chat whose agent the system ended a moment before ouid stopped comes back too', async () => {
  await chatHost.start({ id: 'pty-ended-first', agent: 'claude', projectPath: cwd, cwd, eager: true });
  // A logout or shutdown signals every process at once, so an agent can end before ouid hears it is going.
  (chatHost as unknown as { sessions: Map<string, HostedSession> }).sessions
    .get('pty-ended-first')!
    .emit({ type: 'session', patch: { status: 'exited', statusDetail: 'Claude ended the session' } });
  rememberLiveChats();
  chatHost.killAll();

  await recover(Promise.resolve()).all;
  expect(chatHost.isLive('pty-ended-first')).toBe(true);
});
