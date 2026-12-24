import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawnAgentProcess } from '../../../agents';
import { chatHost } from '../../../chat/host';
import { readKeptImage, readLocalImage } from '../../../chat/keptImages';
import { _resetCacheForTesting, addProject, deleteTaskByNumber } from '../../../db';
import { getUserDataPath } from '../../../paths';
import type { HostedSession } from '../../../chat/hostedSession';
import type { AssistantMessageNode } from '../../../agents/model';
import { writeFakeExecutable } from '../../fakeExecutable';

const originalPath = process.env.PATH;
const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-kept-images-')));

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
});

const sessions = () => (chatHost as unknown as { sessions: Map<string, HostedSession> }).sessions;

const svg = (width: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10"/>`;
const dataUrl = (width: number) => `data:image/svg+xml;base64,${Buffer.from(svg(width)).toString('base64')}`;

test('a reply goes on showing the image it showed after an agent overwrites the file, and the next reply naming that path shows the new one', async () => {
  const id = 'pty-kept-images';
  await chatHost.start({ id, agent: 'claude', projectPath: cwd, cwd, eager: true });
  const session = sessions().get(id)!;
  const shot = path.join(cwd, 'shots', 'the mock.svg');
  fs.mkdirSync(path.dirname(shot));
  const reply = (nodeId: string, status: AssistantMessageNode['status']): AssistantMessageNode => ({
    id: nodeId,
    kind: 'assistant_message',
    createdAt: 0,
    status,
    text: `Here it is:\n\n![mock](${shot})`,
  });
  const shown = (nodeId: string) =>
    (chatHost.snapshot(id)!.nodes.find((node) => node.id === nodeId) as AssistantMessageNode).images?.[shot];

  fs.writeFileSync(shot, svg(10));
  session.emit({ type: 'node', node: reply('first', 'running') });
  expect(shown('first')).toBeUndefined();
  expect(await readLocalImage(shot)).toBe(dataUrl(10));
  session.emit({ type: 'node', node: reply('first', 'complete') });
  const first = shown('first')!;
  expect(await readKeptImage(first)).toBe(dataUrl(10));

  fs.writeFileSync(shot, svg(40));
  // The same reply sent again, as a driver does on a late update, keeps what it kept.
  session.emit({ type: 'node', node: reply('first', 'complete') });
  expect(shown('first')).toBe(first);
  expect(await readLocalImage(shot)).toBe(dataUrl(40));

  session.emit({ type: 'node', node: reply('second', 'complete') });
  expect(await readKeptImage(shown('second')!)).toBe(dataUrl(40));
  expect(await readKeptImage(first)).toBe(dataUrl(10));

  expect(await readKeptImage('../ouijit.db')).toBeNull();
  expect(await readLocalImage('https://example.com/a.png')).toBeNull();
});

test('the same image shown many times is stored once, and a copy is deleted with the last chat showing it, when that chat is deleted for good', async () => {
  const keptDir = path.join(getUserDataPath(), 'chat-images');
  fs.rmSync(keptDir, { recursive: true, force: true });
  const shared = path.join(cwd, 'shared.svg');
  const own = path.join(cwd, 'own.svg');
  fs.writeFileSync(shared, svg(70));
  fs.writeFileSync(own, svg(80));
  const show = (id: string, nodeId: string, file: string) =>
    sessions()
      .get(id)!
      .emit({
        type: 'node',
        node: { id: nodeId, kind: 'assistant_message', createdAt: 0, status: 'complete', text: `![x](${file})` },
      });

  await chatHost.start({ id: 'pty-project-chat', agent: 'claude', projectPath: cwd, cwd, eager: true });
  await chatHost.start({ id: 'pty-task-chat', agent: 'claude', projectPath: cwd, cwd, taskId: 7, eager: true });
  show('pty-project-chat', 'a', shared);
  show('pty-project-chat', 'b', shared);
  show('pty-project-chat', 'c', own);
  show('pty-task-chat', 'd', shared);
  const stored = () => fs.readdirSync(keptDir).sort();
  expect(stored()).toHaveLength(2);
  const sharedCopy = (chatHost.snapshot('pty-task-chat')!.nodes.find((n) => n.id === 'd') as AssistantMessageNode)
    .images![shared];
  // A copy kept within the last minute may belong to a reply not yet saved, so these are made older.
  const aged = () => {
    for (const name of stored()) fs.utimesSync(path.join(keptDir, name), new Date(0), new Date(0));
  };

  sessions().get('pty-task-chat')!.flush();
  aged();
  await chatHost.discard('pty-project-chat');
  expect(stored()).toEqual([sharedCopy]);

  await chatHost.stop('pty-task-chat');
  aged();
  expect(await deleteTaskByNumber(cwd, 7)).toEqual({ success: true });
  expect(stored()).toEqual([]);
});
