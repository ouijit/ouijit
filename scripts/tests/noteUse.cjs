/** Has this process note what it looks at of the repo and which commands it runs. CommonJS, for ouid's bundle to load it first. */

const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const { fileURLToPath } = require('node:url');

const CALLS = {
  file: 'access exists stat lstat statfs open openAsBlob readFile readlink realpath copyFile createReadStream watchFile',
  list: 'readdir opendir watch',
  tree: 'cp link symlink',
};

/** `path(name, kind)` for each path under `root` but outside node_modules, of a kind in CALLS; `command(text)` for each command that can reach it. */
exports.noteUse = function noteUse(root, noted) {
  const inRepo = (file) => file === root || (file.startsWith(`${root}/`) && !file.startsWith(`${root}/node_modules/`));
  const note = (value, kind) => {
    if (value instanceof URL || (typeof value === 'string' && value.startsWith('file:'))) value = fileURLToPath(value);
    if (Buffer.isBuffer(value)) value = value.toString();
    if (typeof value !== 'string') return;
    const file = path.resolve(value);
    if (inRepo(file)) noted.path(path.relative(root, file), kind);
  };
  const wrap = (object, name, before) => {
    const original = object[name];
    if (typeof original !== 'function') return;
    const wrapped = function (...args) {
      before(args);
      return new.target ? Reflect.construct(original, args, original) : original.apply(this, args);
    };
    Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original));
    object[name] = wrapped;
  };

  const fs = require('node:fs');
  for (const [kind, names] of Object.entries(CALLS)) {
    for (const name of names.split(' ')) {
      const first = ([file]) => note(file, kind);
      wrap(fs, name, first);
      wrap(fs, `${name}Sync`, first);
      wrap(fs.promises, name, first);
    }
  }
  if (fs.realpath.native === undefined) throw new Error('fs.realpath lost its native form');

  const seen = (value) => {
    if (typeof value !== 'string' || !value.includes(root)) return;
    const mentioned = value.split(root).slice(1);
    if (mentioned.some((rest) => !rest.startsWith('/node_modules/'))) noted.command(value);
  };
  // A shell sets `_`, and npm a few more, to where the run was started from.
  const inherited = { ...process.env };
  const command = (args) => {
    const options = args.find((arg) => arg && typeof arg === 'object' && !Array.isArray(arg));
    seen(args[0]);
    if (Array.isArray(args[1])) args[1].forEach(seen);
    if (args[0] === process.execPath && args[1]?.[0]?.startsWith?.(`${root}/scripts/`)) {
      args[1] = ['--require', path.join(__dirname, 'noteChildUse.cjs'), ...args[1]];
    }
    // A command that names nothing of the repo can still read it from where it stands.
    const cwd = options?.cwd ? String(options.cwd) : process.cwd();
    if (inRepo(path.resolve(cwd))) noted.command(`${path.basename(String(args[0]))} in ${cwd}`);
    for (const [name, value] of Object.entries(options?.env ?? {})) {
      if (value !== inherited[name] && !/^(PATH|PWD|OLDPWD)$/.test(name)) seen(value);
    }
  };
  const processes = require('node:child_process');
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    wrap(processes, name, command);
  }
  syncBuiltinESMExports();
};
