import * as path from 'node:path';
import { repoRoot } from './ouid';

export const cassettes = path.join(repoRoot, 'src', '__tests__', 'integration', 'chat', 'cassettes');

/**
 * The environment that has every Claude chat on an ouid replay the recording
 * `name` (then `name.2`, … for later agent processes) at its recorded pace.
 */
export function recordedClaude(name: string): Record<string, string> {
  return { OUIJIT_E2E_CHAT: path.join(cassettes, name) };
}
