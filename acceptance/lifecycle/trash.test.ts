import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { addProject, startOuid, trashed } from '../harness/ouid';

test('a trashed task’s worktree, a purged conversation’s folder and a deleted automation’s folder go to the Trash the login shell finds, whole', async () => {
  const ouid = await startOuid();
  const { world } = ouid;
  const project = await addProject(ouid);

  await ouid.run(['task', 'create-and-start', 'Fix auth', '--skip-hook', '--project', project]);
  const { worktreePath } = await ouid.run<{ worktreePath: string }>(['task', 'get', '1', '--project', project]);
  fs.writeFileSync(path.join(worktreePath, 'auth.ts'), 'login\n');
  expect(await ouid.run(['task', 'trash', '1', '--project', project])).toMatchObject({ success: true, trashed: true });
  expect(fs.existsSync(worktreePath)).toBe(false);
  const [worktree] = trashed(world, path.basename(worktreePath));
  expect(fs.readFileSync(path.join(worktree, 'auth.ts'), 'utf8')).toBe('login\n');

  // An ACP agent with no command set fails as it starts, so no agent runs.
  await ouid.run(['settings', 'chat', 'set', '--agent', 'acp']);
  const { info } = await ouid.call<{ info: { id: string } }>('homeChat:new');
  const folder = path.join(await ouid.call<string>('homeChat:dir'), 'conversations', info.id);
  fs.writeFileSync(path.join(folder, 'notes.md'), 'kept\n');
  await ouid.call('homeChat:delete', info.id);
  await ouid.call('trash:purge-chat', info.id);
  expect(fs.existsSync(folder)).toBe(false);
  const [conversation] = trashed(world, info.id);
  expect(fs.readFileSync(path.join(conversation, 'notes.md'), 'utf8')).toBe('kept\n');

  const { id } = await ouid.run<{ id: string }>(['automation', 'create', 'Nightly', '--run', 'true', '--endpoint']);
  const automation = path.join(world.root, 'automations', id);
  fs.writeFileSync(path.join(automation, 'scratch.md'), 'mine\n');
  expect(await ouid.run(['automation', 'delete', id])).toEqual({ deleted: id });
  expect(fs.existsSync(automation)).toBe(false);
  const [deleted] = trashed(world, id);
  expect(fs.readFileSync(path.join(deleted, 'scratch.md'), 'utf8')).toBe('mine\n');
});
