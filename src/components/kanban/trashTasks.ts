import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { loadTasks } from '../../stores/projectDataStore';
import { useUIStore } from '../../stores/uiStore';
import type { TaskTrashRisk } from '../../trashTypes';

/** Longer than this, a description is work of its own, worth a second look before it goes. */
export const LONG_DESCRIPTION = 280;

const UNDO_MS = 8000;

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}

function atRisk(risk: TaskTrashRisk): boolean {
  return (
    risk.unmergedCommits !== 0 ||
    risk.uncommittedFiles !== 0 ||
    !!risk.worktreeKept ||
    risk.descriptionLength > LONG_DESCRIPTION
  );
}

function riskLine(risk: TaskTrashRisk): string {
  const parts = [
    risk.unmergedCommits === null
      ? 'unmerged commits could not be checked'
      : risk.unmergedCommits > 0 && `${plural(risk.unmergedCommits, 'commit')} not on ${risk.base}`,
    risk.uncommittedFiles === null
      ? 'uncommitted files could not be checked'
      : risk.uncommittedFiles > 0 && plural(risk.uncommittedFiles, 'uncommitted file'),
    risk.worktreeKept && `${risk.worktreeKept} is not its worktree and stays`,
    risk.descriptionLength > LONG_DESCRIPTION && 'a long description',
  ].filter(Boolean);
  return parts.join(', ');
}

export function trashConfirmLines(
  entries: { taskNumber: number; name: string; risk: TaskTrashRisk }[],
  retentionDays = 30,
): string[] {
  const lines: string[] = [];
  if (entries.length === 1) {
    const { risk } = entries[0];
    if (risk.unmergedCommits === null) {
      lines.push(`Could not check ${risk.branch} for unmerged commits. The branch is kept.`);
    } else if (risk.unmergedCommits > 0) {
      lines.push(
        `${risk.branch} has ${plural(risk.unmergedCommits, 'commit')} not on ${risk.base}. The branch is kept.`,
      );
    }
    if (risk.uncommittedFiles === null) {
      lines.push('Could not check its worktree for uncommitted files.');
    } else if (risk.uncommittedFiles > 0) {
      const verb = risk.uncommittedFiles === 1 ? 'is' : 'are';
      lines.push(`${plural(risk.uncommittedFiles, 'uncommitted file')} ${verb} saved and put back on restore.`);
    }
    if (risk.worktreeKept) lines.push(`${risk.worktreeKept} is not this task's worktree, so it stays where it is.`);
    if (risk.descriptionLength > LONG_DESCRIPTION) lines.push('Its description is kept with it.');
  } else {
    for (const { taskNumber, name, risk } of entries) {
      if (atRisk(risk)) lines.push(`T-${taskNumber} ${name}: ${riskLine(risk)}`);
    }
    lines.push('Branches are kept, and uncommitted changes saved.');
  }
  lines.push(`Restore from Settings › Trash within ${retentionDays} days.`);
  return lines;
}

/**
 * Every way a task is trashed from the app: confirmed first when something
 * would go with it that is hard to get back, and undoable for a few seconds
 * after.
 */
export async function trashTasks(projectPath: string, taskNumbers: number[]): Promise<void> {
  if (taskNumbers.length === 0) return;
  const cached = useAppStore.getState().taskCacheByProject[projectPath] ?? [];
  const nameOf = (n: number) => cached.find((t) => t.taskNumber === n)?.name ?? `T-${n}`;

  const risks = await Promise.all(
    taskNumbers.map(async (taskNumber) => ({
      taskNumber,
      name: nameOf(taskNumber),
      risk: await window.api.task.trashRisk(projectPath, taskNumber),
    })),
  );
  const known = risks.flatMap((entry) => (entry.risk ? [{ ...entry, risk: entry.risk }] : []));
  if (known.some((entry) => atRisk(entry.risk))) {
    const confirmed = await useUIStore.getState().requestConfirm({
      title:
        taskNumbers.length === 1
          ? `Move “${nameOf(taskNumbers[0])}” to the trash?`
          : `Move ${taskNumbers.length} tasks to the trash?`,
      lines: trashConfirmLines(known),
      confirmLabel: 'Move to Trash',
    });
    if (!confirmed) return;
  }

  const results = await Promise.all(
    taskNumbers.map(async (n) => ({ n, result: await window.api.task.trash(projectPath, n) })),
  );
  await loadTasks(projectPath);
  const trashed = results.filter((r) => r.result.success).map((r) => r.n);
  const failed = results.find((r) => !r.result.success);
  const toast = useProjectStore.getState().addToast;
  if (failed) toast(failed.result.error ?? `Could not trash T-${failed.n}`, 'error');
  if (trashed.length === 0) return;
  toast(trashed.length === 1 ? 'Task moved to trash' : `${trashed.length} tasks moved to trash`, {
    type: 'success',
    durationMs: UNDO_MS,
    actionLabel: 'Undo',
    onAction: () => void restoreTasks(projectPath, trashed),
  });
}

export async function restoreTasks(projectPath: string, taskNumbers: number[]): Promise<void> {
  const results = await Promise.all(taskNumbers.map((n) => window.api.task.restore(projectPath, n)));
  await loadTasks(projectPath);
  const toast = useProjectStore.getState().addToast;
  const failed = results.find((r) => !r.success);
  if (failed) toast(failed.error ?? 'Could not restore', 'error');
  const parked = results.find((r) => r.changesAt);
  if (parked) toast(`Uncommitted changes were left at ${parked.changesAt}`, { type: 'info', persistent: true });
}
