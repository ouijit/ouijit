import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { guardHolders } from '../src/__tests__/holderLeaks';
import { holdBuild, launchableElectron } from './launchable.cjs';
import { endProcessesIn, goneFrom, processesIn } from './processes';
import { makeTemplateRepo } from './templateRepo';

const realRoot = path.join(os.homedir(), 'Ouijit', 'worktrees');

function worktreeDirs(): Set<string> {
  const dirs = new Set<string>();
  for (const project of fs.existsSync(realRoot) ? fs.readdirSync(realRoot) : []) {
    const projectDir = path.join(realRoot, project);
    if (!fs.statSync(projectDir).isDirectory()) continue;
    for (const task of fs.readdirSync(projectDir)) dirs.add(path.join(projectDir, task));
  }
  return dirs;
}

function gitdirOf(worktree: string): string | null {
  try {
    return fs
      .readFileSync(path.join(worktree, '.git'), 'utf8')
      .replace(/^gitdir:\s*/, '')
      .trim();
  } catch {
    return null;
  }
}

// The real app, or another checkout's e2e run, may be starting tasks at the
// same time, so only a worktree of one of this run's repos counts as a leak.
// Workers inherit OUIJIT_E2E_RUN_DIR, and createTestRepo makes repos under it.
export default function globalSetup(): () => Promise<void> {
  const releaseBuild = holdBuild();
  try {
    launchableElectron();
  } catch (error) {
    releaseBuild();
    throw error;
  }
  const holders = guardHolders('ouijit-e2e-run-');
  const runDir = holders.runDir;
  process.env.OUIJIT_E2E_RUN_DIR = runDir;
  makeTemplateRepo(runDir);
  const before = worktreeDirs();
  return async () => {
    const leaked = [...worktreeDirs()].filter(
      (dir) => !before.has(dir) && gitdirOf(dir)?.startsWith(runDir + path.sep),
    );
    releaseBuild();
    const running = (await goneFrom(runDir, 5000)) ? [] : processesIn(runDir);
    if (running.length > 0) await endProcessesIn(runDir);
    await holders.teardown();
    if (running.length > 0)
      throw new Error(`The e2e run left these running; they have been ended:\n${running.join('\n')}`);
    if (leaked.length > 0) {
      throw new Error(`The e2e run left worktrees in ${realRoot}:\n${leaked.join('\n')}`);
    }
  };
}
