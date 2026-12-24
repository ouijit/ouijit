import { execFileSync } from 'node:child_process';
import * as path from 'node:path';

export const TEMPLATE_REPO = 'template-repo';

export function makeTemplateRepo(runDir: string): void {
  execFileSync(
    '/bin/sh',
    [
      '-ec',
      `git init -q --template= "$1" && cd "$1"
       git config user.email test@test.com && git config user.name Test
       echo '# Test Project' > README.md
       git add . && git commit -qm init`,
      'sh',
      path.join(runDir, TEMPLATE_REPO),
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
}
