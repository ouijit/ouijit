import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** The marker Node looks for to tell a binary carries a single-executable blob. */
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

/**
 * The CLI script as a single-executable blob, made by `node`, whose version is
 * the one it runs on. It carries no code cache, which V8 rejects on any other
 * system, so one blob serves every system the CLI is made for.
 */
export function makeCliBlob(node, script, out) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-cli-blob-'));
  try {
    const config = path.join(dir, 'sea-config.json');
    fs.writeFileSync(
      config,
      JSON.stringify({
        main: script,
        output: path.join(dir, 'blob'),
        disableExperimentalSEAWarning: true,
        useCodeCache: false,
        useSnapshot: false,
      }),
    );
    execFileSync(node, ['--experimental-sea-config', config], { stdio: 'ignore' });
    fs.copyFileSync(path.join(dir, 'blob'), `${out}.${process.pid}.partial`);
    // Node writes the blob for its owner alone, and a Linux package's owner is root.
    fs.chmodSync(`${out}.${process.pid}.partial`, 0o644);
    fs.renameSync(`${out}.${process.pid}.partial`, out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * `node`, built for `system`, with the CLI's blob in it, written to `out` whole
 * or not at all. On a Mac it is signed ad hoc, as Apple silicon runs nothing
 * unsigned; a release signs it again with its own identity. A Mac's binary made
 * elsewhere is left for the Mac to sign.
 */
export async function makeCliExecutable(node, blob, out, system) {
  const { inject } = (await import('postject')).default;
  const partial = `${out}.${process.pid}.partial`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(node, partial);
  fs.chmodSync(partial, 0o755);
  const signHere = system === 'darwin' && process.platform === 'darwin';
  // Node's own signature covers bytes the blob changes, so it has to go first.
  if (signHere) execFileSync('codesign', ['--remove-signature', partial]);
  await inject(partial, 'NODE_SEA_BLOB', fs.readFileSync(blob), {
    sentinelFuse: SEA_FUSE,
    ...(system === 'darwin' && { machoSegmentName: 'NODE_SEA' }),
  });
  if (signHere) execFileSync('codesign', ['--sign', '-', '--force', partial]);
  fs.renameSync(partial, out);
}
