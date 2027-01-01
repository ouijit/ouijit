import { execFileSync } from 'node:child_process';

export function findTool(name: string): string | null {
  try {
    return (
      execFileSync('/usr/bin/which', [name], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || null
    );
  } catch {
    return null;
  }
}
