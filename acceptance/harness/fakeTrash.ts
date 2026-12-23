import * as fs from 'node:fs';
import * as path from 'node:path';
import type { World } from './ouid';

const LOGIN_SHELL = fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';

/**
 * macOS's `trash` moves into the account's own ~/.Trash whatever HOME says, so
 * the world's login shell puts this one first on PATH: it moves what it is
 * given into the world. On Linux the Trash is found from HOME, which is
 * already the world's.
 */
const TRASH = `
const fs = require('fs'), path = require('path');
const bin = __BIN__;
fs.mkdirSync(bin, { recursive: true });
for (const item of process.argv.slice(2).filter((arg) => !arg.startsWith('-'))) {
  let dest = path.join(bin, path.basename(item));
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(bin, path.basename(item) + ' ' + i);
  fs.renameSync(item, dest);
}
`;

export interface FakeTrash {
  /** What `startOuid` needs for the world's login shell to put the fake on PATH. */
  env: Record<string, string>;
  /** The names of what is in the world's Trash. */
  contents(): string[];
}

export function installFakeTrash(world: World): FakeTrash {
  const contents =
    process.platform === 'darwin'
      ? path.join(world.root, 'Trash')
      : path.join(world.home, '.local', 'share', 'Trash', 'files');
  const bin = path.join(world.home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'trash'),
    `#!${process.execPath}\n${TRASH.replace('__BIN__', JSON.stringify(contents))}`,
    {
      mode: 0o755,
    },
  );
  const rc = 'export PATH="$HOME/.local/bin:$PATH"\n';
  for (const file of ['.zprofile', '.zshrc', '.bash_profile', '.bashrc'])
    fs.appendFileSync(path.join(world.home, file), rc);
  return {
    env: { SHELL: LOGIN_SHELL, ZDOTDIR: world.home },
    contents: () => (fs.existsSync(contents) ? fs.readdirSync(contents) : []),
  };
}
