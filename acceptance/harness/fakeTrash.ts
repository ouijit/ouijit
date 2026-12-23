import * as fs from 'node:fs';
import * as path from 'node:path';
import type { World } from './ouid';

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

/** Where the world's Trash keeps what was moved into it. */
function trashOf(world: World): string {
  return process.platform === 'darwin'
    ? path.join(world.root, 'Trash')
    : path.join(world.home, '.local', 'share', 'Trash', 'files');
}

/** Every world gets it, so no server under test reaches the account's own Trash. */
export function installFakeTrash(world: World): void {
  const bin = fakeTrashBin(world);
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'trash'),
    `#!${process.execPath}\n${TRASH.replace('__BIN__', JSON.stringify(trashOf(world)))}`,
    {
      mode: 0o755,
    },
  );
  const rc = `export PATH=${JSON.stringify(bin)}:"$PATH"\n`;
  for (const file of ['.zprofile', '.zshrc', '.bash_profile', '.bashrc'])
    fs.appendFileSync(path.join(world.home, file), rc);
}

export function fakeTrashBin(world: World): string {
  return path.join(world.root, 'fake-trash');
}

/** The names of what is in the world's Trash. */
export function trashContents(world: World): string[] {
  const dir = trashOf(world);
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}
