import { createHash } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import { ROOT } from './records.mjs';

// Under the temp folder, since a socket's whole path has to fit in 104 bytes.
export const SOCKET = path.join(
  os.tmpdir(),
  `ouijit-tests-${createHash('sha1').update(ROOT).digest('hex').slice(0, 12)}.sock`,
);
