/**
 * What the integration tests run built: ouid, its holder and the `ouijit`
 * command. ouid notes what of its source a test enters; the rest count as used
 * whole, through the files they are made from.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { build } from 'esbuild';
import { transformWithOxc } from 'vite';
import { buildHolder } from '../build-holder.mjs';
import { buildCliExecutable } from '../build-ouid-payload.mjs';
import { buildOuid } from '../build-ouid.mjs';
import { ROOT } from './records.mjs';
import { AT_ONCE, instrument } from './units.mjs';

const HOLDER = 'src/ouid/holder.c';

export class Builds {
  constructor() {
    this.key = null;
    this.ouid = [];
    this.cli = [];
    this.transformed = new Map();
  }

  /** Builds them again if anything they are made from has changed since. */
  async refresh(tree) {
    if (this.key !== null && this.key === this.madeFrom(tree)) return;
    const ouid = new Set();
    const plugin = {
      name: 'note-use',
      setup: ({ onLoad }) =>
        onLoad({ filter: /./ }, async ({ path: full }) => {
          const name = path.relative(ROOT, full);
          if (name.startsWith('node_modules/')) return;
          ouid.add(name);
          if (/\.ts$/.test(name)) return { contents: await this.instrumented(tree, name), loader: 'js' };
        }),
    };
    const first = `require(${JSON.stringify(path.join(import.meta.dirname, 'noteChildUse.cjs'))});`;
    const [{ metafile }] = await Promise.all([
      build({
        entryPoints: [path.join(ROOT, 'src/cli/index.ts')],
        absWorkingDir: ROOT,
        bundle: true,
        platform: 'node',
        metafile: true,
        write: false,
        outdir: '.',
        logLevel: 'error',
      }),
      buildOuid(path.join(ROOT, 'dist-ouid', 'ouid.cjs'), { first, plugins: [plugin] }),
      buildCliExecutable(path.join(ROOT, 'resources', 'bin')),
    ]);
    buildHolder(path.join(ROOT, 'resources', 'bin', 'ouijit-holder'));
    this.ouid = [...ouid].sort();
    this.cli = Object.keys(metafile.inputs).filter((name) => !name.startsWith('node_modules/'));
    this.key = this.madeFrom(tree);
  }

  madeFrom(tree) {
    const sources = new Set([...this.ouid, ...this.cli, HOLDER]);
    // Another run here, without the tests' own runner, puts its builds in the same places.
    const built = ['dist-ouid/ouid.cjs', 'dist-cli/ouijit.js'].map((name) => {
      const stat = fs.statSync(path.join(ROOT, name), { throwIfNoEntry: false });
      return `${name} ${stat?.ino} ${stat?.mtimeMs}`;
    });
    return [...built, ...[...sources].map((name) => `${name} ${tree.signature(name)} ${tree.shadows(name)}`)].join(
      '\n',
    );
  }

  async instrumented(tree, name) {
    const signature = tree.signature(name);
    const known = this.transformed.get(name);
    if (known?.signature === signature) return known.code;
    const full = path.join(ROOT, name);
    const { code } = await transformWithOxc(fs.readFileSync(full, 'utf8'), full, { sourcemap: false });
    const noting = instrument(code, name, AT_ONCE);
    this.transformed.set(name, { signature, code: noting });
    return noting;
  }

  /** The files a built one is made from, or null for one that is not built here; the scripts building them are part of every test. */
  sourcesOf(name) {
    // ouid notes its own.
    if (name === 'dist-ouid/ouid.cjs') return [];
    if (name === 'dist-ouid/holder.c' || name === 'resources/bin/ouijit-holder') return [HOLDER];
    if (/^(dist-cli\/ouijit\.js|resources\/bin\/(ouijit|ouijit\.blob|\.ouijit-made))$/.test(name)) return this.cli;
    return null;
  }
}
