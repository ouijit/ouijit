import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { writeFakeExecutable } from '../../fakeExecutable';
import { shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-system-trash-');
const home = path.join(root, 'home');
const bin = path.join(home, 'bin');
const fakeTrash = path.join(root, 'Trash');
const project = path.join(root, 'project');
let ouid: OuidProcess | undefined;

// The user's shell puts a `trash` of its own first on PATH, as Homebrew's or trash-cli would.
fs.mkdirSync(bin, { recursive: true });
fs.mkdirSync(fakeTrash);
writeFakeExecutable(
  path.join(bin, 'trash'),
  '#!/bin/sh\nfor p in "$@"; do d=$(mktemp -d "${0%/*}/../../Trash/XXXXXX") && mv "$p" "$d/" || exit 1; done\n',
);
for (const rc of ['.zprofile', '.bash_profile', '.profile'])
  fs.writeFileSync(path.join(home, rc), `export PATH="${bin}:$PATH"\n`);
fs.mkdirSync(project);
execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: project });

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

const inTrash = (name: string) =>
  fs
    .readdirSync(fakeTrash)
    .map((dir) => path.join(fakeTrash, dir, name))
    .filter((item) => fs.existsSync(item));

test('a trashed task’s worktree and a purged conversation’s folder go to the Trash the user’s shell finds', async () => {
  ouid = await startOuid(path.join(root, 'data'), { HOME: home });
  const { connection } = ouid;
  const api = (await connection.invoke('e2e:api', [])) as { url: string; credentialFile: string };
  const ouijit = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [path.resolve(__dirname, '../../../../dist-cli/ouijit.js'), ...args], {
        env: { ...process.env, OUIJIT_API_URL: api.url, OUIJIT_CREDENTIAL_FILE: api.credentialFile },
        encoding: 'utf8',
      }),
    );
  expect(await connection.invoke('add-project', [project])).toMatchObject({ success: true });

  ouijit('task', 'create-and-start', 'Fix auth', '--skip-hook', '--project', project);
  const { worktreePath } = ouijit('task', 'get', '1', '--project', project) as { worktreePath: string };
  fs.writeFileSync(path.join(worktreePath, 'auth.ts'), 'login\n');
  expect(ouijit('task', 'trash', '1', '--project', project)).toMatchObject({ success: true, trashed: true });
  expect(fs.existsSync(worktreePath)).toBe(false);
  const [worktree] = inTrash(path.basename(worktreePath));
  expect(fs.readFileSync(path.join(worktree, 'auth.ts'), 'utf8')).toBe('login\n');

  // An ACP agent with no command set fails as it starts, so no agent runs.
  ouijit('settings', 'chat', 'set', '--agent', 'acp');
  const { info } = (await connection.invoke('homeChat:new', [])) as { info: { id: string } };
  const folder = path.join((await connection.invoke('homeChat:dir', [])) as string, 'conversations', info.id);
  fs.writeFileSync(path.join(folder, 'notes.md'), 'kept\n');
  await connection.invoke('homeChat:delete', [info.id]);
  await connection.invoke('trash:purge-chat', [info.id]);
  expect(fs.existsSync(folder)).toBe(false);
  const [conversation] = inTrash(info.id);
  expect(fs.readFileSync(path.join(conversation, 'notes.md'), 'utf8')).toBe('kept\n');
}, 60_000);
