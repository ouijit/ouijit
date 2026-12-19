import { getViewedFiles, setFileViewed } from '../../github/viewedFiles';
import { typedHandle } from '../helpers';
import {
  getAvailability,
  getInbox,
  searchPullRequests,
  searchIssues,
  getPullRequest,
  getPullRequestFreshness,
  getPullRequestFiles,
  getPullRequestFileDiff,
  getPullRequestFileVersions,
  getIssues,
  getIssue,
  listUserRepos,
  resolveRepo,
  linkTaskToIssue,
  detectPullRequestForTask,
  detectPullRequestsForProject,
  listDrafts,
  saveDraft,
  discardDraft,
  submitPullRequestReview,
  commentOnPullRequest,
  replyToThread,
  deleteComment,
  resolveThread,
  createPullRequestForTask,
  mergePr,
  closePr,
  leavePrMergeQueue,
  getPullRequestLens,
  writeLensWithAgent,
  createTaskFromIssue,
  prepareTaskFromPullRequest,
} from '../../github/service';

/**
 * The gating — experimental flag, `gh` presence, auth, remote — lives in the
 * service, so the REST router gets the same guarantees from the same code.
 */
export function registerGithubHandlers(): void {
  typedHandle('github:availability', (projectPath, recheck) => getAvailability(projectPath, recheck));
  typedHandle('github:inbox', (projectPath, after) => getInbox(projectPath, after));
  typedHandle('github:search-pull-requests', (projectPath, query) => searchPullRequests(projectPath, query));
  typedHandle('github:pull-request', (projectPath, number) => getPullRequest(projectPath, number));
  typedHandle('github:pull-request-freshness', (projectPath, number) => getPullRequestFreshness(projectPath, number));
  typedHandle('github:pull-request-files', (projectPath, number, baseSha, headSha) =>
    getPullRequestFiles(projectPath, number, baseSha, headSha),
  );
  typedHandle(
    'github:pull-request-file-diff',
    (projectPath, number, baseSha, headSha, filePath, contextLines, oldPath) =>
      getPullRequestFileDiff(projectPath, number, baseSha, headSha, filePath, contextLines, oldPath),
  );
  typedHandle('github:pull-request-file-versions', (projectPath, number, baseSha, headSha, filePath, oldPath) =>
    getPullRequestFileVersions(projectPath, number, baseSha, headSha, filePath, oldPath),
  );
  typedHandle('github:user-repos', () => listUserRepos());
  typedHandle('github:resolve-repo', (ref) => resolveRepo(ref));
  typedHandle('github:issues', (projectPath, page) => getIssues(projectPath, page));
  typedHandle('github:search-issues', (projectPath, query) => searchIssues(projectPath, query));
  typedHandle('github:issue', (projectPath, number) => getIssue(projectPath, number));

  typedHandle('github:link-task-issue', (projectPath, taskNumber, issueNumber) =>
    linkTaskToIssue(projectPath, taskNumber, issueNumber),
  );
  typedHandle('github:detect-task-pr', (projectPath, taskNumber) => detectPullRequestForTask(projectPath, taskNumber));
  typedHandle('github:detect-project-prs', (projectPath) => detectPullRequestsForProject(projectPath));

  typedHandle('github:drafts', (projectPath, prNumber, head) => listDrafts(projectPath, prNumber, head));
  typedHandle('github:save-draft', (projectPath, input) => saveDraft(projectPath, input));
  typedHandle('github:discard-draft', (projectPath, draftId) => discardDraft(projectPath, draftId));
  typedHandle('github:submit-review', (projectPath, prNumber, event, body) =>
    submitPullRequestReview(projectPath, prNumber, event, body),
  );
  typedHandle('github:comment', (projectPath, prNumber, body) => commentOnPullRequest(projectPath, prNumber, body));
  typedHandle('github:reply-to-thread', (projectPath, prNumber, commentId, body) =>
    replyToThread(projectPath, prNumber, commentId, body),
  );
  typedHandle('github:delete-comment', (projectPath, kind, commentId) => deleteComment(projectPath, kind, commentId));
  typedHandle('github:resolve-thread', (projectPath, threadId, resolved) =>
    resolveThread(projectPath, threadId, resolved),
  );
  typedHandle('github:create-pr', (projectPath, taskNumber, options) =>
    createPullRequestForTask(projectPath, taskNumber, options),
  );
  typedHandle('github:lens', (projectPath, prNumber, headSha) => getPullRequestLens(projectPath, prNumber, headSha));
  typedHandle('github:run-lens', (projectPath, prNumber, lensId) => writeLensWithAgent(projectPath, prNumber, lensId));
  typedHandle('github:viewed-files', (projectPath, prNumber, headSha) =>
    getViewedFiles(projectPath, prNumber, headSha),
  );
  typedHandle('github:set-file-viewed', (projectPath, prNumber, headSha, path, viewed) =>
    setFileViewed(projectPath, prNumber, headSha, path, viewed),
  );
  typedHandle('github:merge-pr', (projectPath, prNumber, options) => mergePr(projectPath, prNumber, options));
  typedHandle('github:close-pr', (projectPath, prNumber, comment) => closePr(projectPath, prNumber, comment));
  typedHandle('github:leave-merge-queue', (projectPath, prNumber) => leavePrMergeQueue(projectPath, prNumber));
  typedHandle('github:task-from-issue', (projectPath, issueNumber) => createTaskFromIssue(projectPath, issueNumber));
  typedHandle('github:task-from-pr', (projectPath, prNumber) => prepareTaskFromPullRequest(projectPath, prNumber));
}
