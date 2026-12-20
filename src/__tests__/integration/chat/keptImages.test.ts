import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawnAgentProcess } from '../../../agents';
import { chatHost } from '../../../chat/host';
import { readKeptImage, readLocalImage } from '../../../chat/keptImages';
import { _resetCacheForTesting, addProject } from '../../../db';
import type { HostedSession } from '../../../chat/hostedSession';
import type { AssistantMessageNode } from '../../../agents/model';

const originalPath = process.env.PATH;
const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-kept-images-')));

beforeAll(async () => {
  _resetCacheForTesting();
  await addProject(cwd);
  const bin = path.join(cwd, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n', { mode: 0o755 });
  process.env.PATH = `${bin}:${originalPath}`;
  chatHost._setOptionsForTesting({
    spawnProcess: (_file, _args, dir, env) => spawnAgentProcess('/bin/sleep', ['60'], dir, env),
  });
});

afterAll(async () => {
  await chatHost.stopAll();
  process.env.PATH = originalPath;
});

const svg = (width: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10"/>`;
const dataUrl = (width: number) => `data:image/svg+xml;base64,${Buffer.from(svg(width)).toString('base64')}`;

test('a reply goes on showing the image it showed after an agent overwrites the file, and the next reply naming that path shows the new one', async () => {
  const id = 'pty-kept-images';
  await chatHost.start({ id, agent: 'claude', projectPath: cwd, cwd, eager: true });
  const session = (chatHost as unknown as { sessions: Map<string, HostedSession> }).sessions.get(id)!;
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
