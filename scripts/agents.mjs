/** The agent registry the app reads, for scripts that Node runs as they are. */

import * as path from 'node:path';
import { importLeaf } from './importLeaf.mjs';

export const { NAMED_AGENTS } = await importLeaf(path.join(import.meta.dirname, '../src/agents/registry.ts'));
