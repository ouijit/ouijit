import { typedHandle } from '../helpers';
import { validateBranchName, generateBranchName, listWorktrees, shipWorktree } from '../../worktree';
import { getNextTaskNumber } from '../../db';
import { getWorktreeDiff, getWorktreeFileDiff, mergeWorktreeBranch, listBranches, getMainBranch } from '../../git';

export function registerWorktreeHandlers(): void {
  typedHandle('worktree:validate-branch-name', (projectPath, branchName) =>
    validateBranchName(projectPath, branchName),
  );

  typedHandle('worktree:generate-branch-name', async (projectPath, name) => {
    const taskNumber = await getNextTaskNumber(projectPath);
    return generateBranchName(name, taskNumber);
  });

  typedHandle('worktree:list', (projectPath) => listWorktrees(projectPath));

  typedHandle('worktree:get-diff', (projectPath, worktreeBranch, targetBranch) =>
    getWorktreeDiff(projectPath, worktreeBranch, targetBranch),
  );

  typedHandle('worktree:get-file-diff', (gitPath, base, filePath, oldPath, contextLines) =>
    getWorktreeFileDiff(gitPath, base, filePath, oldPath, contextLines),
  );

  typedHandle('worktree:merge', (projectPath, worktreeBranch) => mergeWorktreeBranch(projectPath, worktreeBranch));

  typedHandle('worktree:ship', (projectPath, worktreeBranch, commitMessage) =>
    shipWorktree(projectPath, worktreeBranch, commitMessage),
  );

  typedHandle('worktree:list-branches', (projectPath) => listBranches(projectPath));
  typedHandle('worktree:get-main-branch', (projectPath) => getMainBranch(projectPath));
}
