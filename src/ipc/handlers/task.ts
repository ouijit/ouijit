import { typedHandle } from '../helpers';
import { saveAttachment } from '../../attachments';
import { createTaskWorktree, createTodoTask, checkTaskWorktree, recoverTaskWorktree } from '../../worktree';
import { setTaskMergeTarget, setTaskName, setTaskParent, setTaskSurface } from '../../db';
import { restoreTask, taskTrashRisk, trashTask } from '../../taskTrash';
import {
  beginTask,
  setTaskStatusWithHooks,
  reorderTaskWithHooks,
  getTasksWithWorkspaces,
  getTaskWithWorkspace,
  createBranchFromTask,
  updateTaskDescription,
} from '../../taskLifecycle';

export function registerTaskHandlers(): void {
  typedHandle('task:create', (projectPath, name, prompt) => createTodoTask(projectPath, name, prompt));

  typedHandle('task:create-and-start', (projectPath, name, prompt, branchName) =>
    createTaskWorktree(projectPath, name, prompt, branchName),
  );

  typedHandle('task:start', (projectPath, taskNumber, branchName) => beginTask(projectPath, taskNumber, branchName));

  typedHandle('task:get-all', (projectPath) => getTasksWithWorkspaces(projectPath));
  typedHandle('task:get-by-number', (projectPath, taskNumber) => getTaskWithWorkspace(projectPath, taskNumber));

  typedHandle('task:set-status', (projectPath, taskNumber, status, keep) =>
    setTaskStatusWithHooks(projectPath, taskNumber, status, { keep: keep ?? [] }),
  );

  typedHandle('task:trash', (projectPath, taskNumber) => trashTask(projectPath, taskNumber));
  typedHandle('task:trash-risk', (projectPath, taskNumber) => taskTrashRisk(projectPath, taskNumber));
  typedHandle('task:restore', (projectPath, taskNumber) => restoreTask(projectPath, taskNumber));

  typedHandle('task:set-merge-target', (projectPath, taskNumber, mergeTarget) =>
    setTaskMergeTarget(projectPath, taskNumber, mergeTarget),
  );

  typedHandle('task:set-surface', (projectPath, taskNumber, surface) =>
    setTaskSurface(projectPath, taskNumber, surface),
  );

  typedHandle('task:set-name', (projectPath, taskNumber, name) => setTaskName(projectPath, taskNumber, name));

  typedHandle('task:set-description', (projectPath, taskNumber, description) =>
    updateTaskDescription(projectPath, taskNumber, description),
  );

  typedHandle('task:reorder', (projectPath, taskNumber, newStatus, targetIndex, keep) =>
    reorderTaskWithHooks(projectPath, taskNumber, newStatus, targetIndex, { keep: keep ?? [] }),
  );

  typedHandle('task:check-worktree', (projectPath, taskNumber) => checkTaskWorktree(projectPath, taskNumber));

  typedHandle('task:recover', (projectPath, taskNumber) => recoverTaskWorktree(projectPath, taskNumber));

  typedHandle('task:create-from-task', (projectPath, parentTaskNumber, name) =>
    createBranchFromTask(projectPath, parentTaskNumber, name),
  );

  typedHandle('task:set-parent', (projectPath, taskNumber, parentTaskNumber, mergeTarget) =>
    setTaskParent(projectPath, taskNumber, parentTaskNumber, mergeTarget),
  );

  typedHandle('task:save-attachment', (data, name) => saveAttachment(data, name));
}
