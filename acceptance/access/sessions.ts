import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Ouid } from '../harness/ouid';
import { tmpDir } from '../harness/ouid';

export type CliAccess = 'view' | 'own-task' | 'board';

export interface StartedTask {
  taskNumber: number;
  branch: string;
  worktreePath: string;
}

/**
 * A Custom sandbox launcher that records its arguments and runs what follows
 * `--` unconfined, so a terminal counts as sandboxed without nono.
 */
export function passthroughLauncher(): { file: string; calls: () => string[][] } {
  const dir = tmpDir('ouid-launcher-');
  const file = path.join(dir, 'launch');
  const calls = path.join(dir, 'calls');
  fs.mkdirSync(calls);
  fs.writeFileSync(
    file,
    `#!/bin/sh\nprintf '%s\\0' "$@" > ${JSON.stringify(calls)}/$(date +%s%N)-$$\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n`,
    { mode: 0o755 },
  );
  return {
    file,
    calls: () =>
      fs.readdirSync(calls).map((name) => fs.readFileSync(path.join(calls, name), 'utf8').split('\0').slice(0, -1)),
  };
}

export async function useSandbox(ouid: Ouid, project: string, launcher: string): Promise<void> {
  await ouid.run(['settings', 'sandbox', 'set', '--launcher', launcher, '--project', project]);
}

export async function setAccess(ouid: Ouid, project: string, level: CliAccess): Promise<void> {
  await ouid.run(['settings', 'sandbox', 'set', '--cli-access', level, '--project', project]);
}

export async function startTask(ouid: Ouid, project: string, name: string): Promise<StartedTask> {
  const created = await ouid.run<{ task: { taskNumber: number } }>(['task', 'create', name, '--project', project]);
  const started = await ouid.run<{ task: StartedTask }>([
    'task',
    'start',
    String(created.task.taskNumber),
    '--project',
    project,
  ]);
  return started.task;
}

export async function openTerminal(
  ouid: Ouid,
  project: string,
  options: { task?: StartedTask; sandboxed?: boolean; runner?: string; label?: string } = {},
): Promise<string> {
  const { task } = options;
  const spawned = await ouid.call<{ success: boolean; ptyId?: string; error?: string }>('pty:spawn', {
    cwd: task?.worktreePath ?? project,
    projectPath: project,
    cols: 80,
    rows: 24,
    ...(options.label && { label: options.label }),
    ...(task && { taskId: task.taskNumber, worktreePath: task.worktreePath }),
    ...(options.sandboxed && { sandbox: 'custom' }),
    ...(options.runner && { isRunner: true, parentPtyId: options.runner }),
  });
  if (!spawned.success || !spawned.ptyId) throw new Error(`pty:spawn: ${spawned.error}`);
  return spawned.ptyId;
}

export const inProject = (route: string, project: string) =>
  `${route}${route.includes('?') ? '&' : '?'}project=${encodeURIComponent(project)}`;
