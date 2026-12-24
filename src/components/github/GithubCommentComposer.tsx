import { useGithubStore } from '../../stores/githubStore';
import { useProjectStore } from '../../stores/projectStore';
import { CommentComposer } from '../issues/CommentComposer';

/** `subject` is which thread the comment lands on, and therefore what to reload after. */
type GithubCommentComposerProps = { projectPath: string; number: number } & (
  | { subject: 'issue' }
  | { subject: 'pr'; closable?: boolean }
);

/**
 * One endpoint serves pull requests and issues alike — GitHub keeps pull
 * request conversation on the issue thread — so only the reload differs.
 */
export function GithubCommentComposer(props: GithubCommentComposerProps) {
  const { projectPath, number, subject } = props;
  const closable = props.subject === 'pr' && props.closable === true;
  // From the open item, which is always loaded here; the inbox may not be, so
  // the box shows a placeholder until the list arrives.
  const viewer = useGithubStore((s) => s.detail?.viewer ?? s.issue?.viewer ?? s.inbox?.viewer);
  const viewerAvatarUrl = useGithubStore(
    (s) => s.detail?.viewerAvatarUrl ?? s.issue?.viewerAvatarUrl ?? s.inbox?.viewerAvatarUrl,
  );

  const post = async (body: string) => {
    const result = await window.api.github.comment(projectPath, number, body);
    if (!result.success) {
      useProjectStore.getState().addToast(result.error ?? 'Could not post the comment', 'error');
      return false;
    }
    const store = useGithubStore.getState();
    await (subject === 'issue' ? store.reloadIssue(projectPath) : store.reloadDetail(projectPath));
    return true;
  };

  const close = async (comment: string) => {
    const result = await window.api.github.closePr(projectPath, number, comment);
    if (result.success) useProjectStore.getState().addToast(`Closed #${number}`, 'success');
    else useProjectStore.getState().addToast(result.error ?? 'Could not close the pull request', 'error');
    // Reloaded on failure too: the close may have gone through with only its comment refused.
    const store = useGithubStore.getState();
    await Promise.all([store.reloadDetail(projectPath), store.loadInbox(projectPath)]);
    return result.success;
  };

  return (
    <CommentComposer
      viewer={viewer}
      viewerAvatarUrl={viewerAvatarUrl}
      onPost={post}
      close={closable ? { label: 'Close pull request', run: close } : undefined}
    />
  );
}
