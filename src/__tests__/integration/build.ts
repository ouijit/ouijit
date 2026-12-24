import * as path from 'node:path';
import { buildHolder } from '../../../scripts/build-holder.mjs';
import { buildOuid } from '../../../scripts/build-ouid.mjs';
import { buildCliExecutable } from '../../../scripts/build-ouid-payload.mjs';

const repo = path.resolve(__dirname, '../../..');

/** This checkout's ouid for plain Node, its holder and the `ouijit` command, built before any worker starts. */
export default async function setup(): Promise<void> {
  // scripts/tests builds them itself, before each of the runs its workers last through.
  if (process.env.OUIJIT_TEST_TRACE === '1') return;
  buildHolder(path.join(repo, 'resources', 'bin', 'ouijit-holder'));
  await buildOuid(path.join(repo, 'dist-ouid', 'ouid.cjs'));
  await buildCliExecutable(path.join(repo, 'resources', 'bin'));
}
