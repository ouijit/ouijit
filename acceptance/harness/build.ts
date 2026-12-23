import * as path from 'node:path';
import { buildHolder } from '../../scripts/build-holder.mjs';
import { buildOuid } from '../../scripts/build-ouid.mjs';
import { buildCliExecutable } from '../../scripts/build-ouid-payload.mjs';

const repo = path.resolve(__dirname, '../..');

/** This checkout's ouid, holder and CLI, unless OUID_BIN and OUIJIT_CLI name others to test. */
export default async function setup(): Promise<void> {
  if (!process.env.OUID_BIN) {
    buildHolder(path.join(repo, 'resources', 'bin', 'ouijit-holder'));
    await buildOuid(path.join(repo, 'dist-ouid', 'ouid.cjs'));
  }
  if (!process.env.OUIJIT_CLI) await buildCliExecutable(path.join(repo, 'resources', 'bin'));
}
