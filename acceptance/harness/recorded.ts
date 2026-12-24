import * as path from 'node:path';
import { repoRoot } from './ouid';

export const cassettes = path.join(repoRoot, 'src', '__tests__', 'integration', 'chat', 'cassettes');

/**
 * The environment that has every Claude chat on an ouid replay the recording
 * `name` (then `name.2`, … for later agent processes) at its recorded pace.
 * Without OUIJIT_E2E_STUB_AGENTS ouid takes PATH from the login shell, where a
 * real `claude` can come ahead of the stand-in.
 */
export function recordedClaude(name: string): Record<string, string> {
  return { OUIJIT_E2E_CHAT: path.join(cassettes, name), OUIJIT_E2E_STUB_AGENTS: '1' };
}
