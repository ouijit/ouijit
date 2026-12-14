import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { spawnAgentProcess } from '../../../agents';
import { chatHost } from '../../../chat/host';
import { onChatWanted, sessionSubject } from '../../../chat/wake';
import { _resetCacheForTesting, getChatRepo } from '../../../db';
import { rememberLiveChats } from '../../../ouid/drain';
import { recover, stopRecovering } from '../../../ouid/recovery';
import type { ChatNode } from '../../../chat/model';

const originalPath = process.env.PATH;
const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-resume-')));

beforeAll(() => {
  _resetCacheForTesting();
  // Claude stands in as a process that never answers: what is under test is what ouid does around it.
  const bin = path.join(cwd, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n', { mode: 0o755 });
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

describe('a chat cut off by a crash', () => {
  test('comes back on its conversation with the cut-off turn marked interrupted, and its follower is told', async () => {
    const start = (id: string) => chatHost.start({ id, agent: 'claude', projectPath: cwd, cwd, eager: true });
    await start('pty-follower');
    await start('pty-worker');
    getChatRepo().follow(sessionSubject('pty-worker'), 'pty-follower');
    // Only the worker's agent was running when ouid went down.
    await chatHost.stop('pty-follower');
    rememberLiveChats();
    await chatHost.stopAll();

    // ouid went down mid-turn: the worker's conversation was saved with work still running.
    const row = getChatRepo().get('pty-worker')!;
    const running = { id: 'cut-off', kind: 'subagent', createdAt: 0, title: 'Reading the repo', status: 'running' };
    getChatRepo().save(row, [{ nodeId: running.id, position: 99, body: JSON.stringify(running) }], []);

    const wanted: string[] = [];
    const stop = onChatWanted((id) => wanted.push(id));
    await recover(Promise.resolve()).all;
    stop();

    expect(chatHost.isLive('pty-worker')).toBe(true);
    expect(chatHost.isLive('pty-follower')).toBe(false);
    const node = chatHost.snapshot('pty-worker')!.nodes.find((n: ChatNode) => n.id === 'cut-off');
    expect(node).toMatchObject({ status: 'interrupted' });
    expect(wanted).toContain('pty-follower');
  });
});
