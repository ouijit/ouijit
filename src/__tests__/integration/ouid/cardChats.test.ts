import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawnAgentProcess } from '../../../agents';
import { chatHost } from '../../../chat/host';
import { _resetCacheForTesting, addProject, createTask, getChatRepo, setTaskStatus } from '../../../db';
import { cardChats, cardStates, setCardState } from '../../../ouid/cards';
import { writeFakeExecutable } from '../../fakeExecutable';

const originalPath = process.env.PATH;
const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-card-chats-')));

beforeAll(async () => {
  _resetCacheForTesting();
  await addProject(cwd);
  const bin = path.join(cwd, 'bin');
  fs.mkdirSync(bin);
  writeFakeExecutable(path.join(bin, 'claude'), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n');
  process.env.PATH = `${bin}:${originalPath}`;
  chatHost._setOptionsForTesting({
    spawnProcess: (_file, _args, dir, env) => spawnAgentProcess('/bin/sleep', ['60'], dir, env),
  });
});

afterAll(async () => {
  await chatHost.stopAll();
  process.env.PATH = originalPath;
  fs.rmSync(cwd, { recursive: true, force: true });
});

test("a stopped chat's card comes back while its task is open, and is dropped for good once the task is done or gone, or its chat deleted", async () => {
  await createTask(cwd, 1, 'Still going', { status: 'in_progress' });
  await createTask(cwd, 2, 'Finished', { status: 'in_progress' });
  await createTask(cwd, 3, 'Deleted for good', { status: 'in_progress' });
  const chats: Record<string, number | null> = {
    'pty-open-task': 1,
    'pty-done-task': 2,
    'pty-no-such-task': 9,
    'pty-project': null,
    'pty-running': 2,
    'pty-deleted-task': 3,
  };
  for (const [id, taskId] of Object.entries(chats)) {
    await chatHost.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId, eager: true });
    setCardState(id, { chat: true });
  }
  for (const id of Object.keys(chats)) if (id !== 'pty-running') await chatHost.stop(id);
  await setTaskStatus(cwd, 2, 'done');
  getChatRepo().deleteForTask(cwd, 3);

  const shown = (await cardChats()).map(({ info }) => info.id).sort();
  expect(shown).toEqual(['pty-open-task', 'pty-project', 'pty-running']);
  expect(Object.keys(cardStates()).sort()).toEqual(['pty-open-task', 'pty-project', 'pty-running']);

  await setTaskStatus(cwd, 2, 'in_progress');
  expect((await cardChats()).map(({ info }) => info.id)).not.toContain('pty-done-task');
});
