import { useState, type ReactNode } from 'react';
import type {
  MergeMethod,
  MergeOptions,
  MergeQueueStage,
  MergeQueueStatus,
  PullRequestDetail,
  ReviewDraft,
  ReviewEvent,
} from '../../github/types';
import { reviewSubmitProblem } from '../../github/reviewRules';
import type { GithubActionResult } from '../../types';
import { describeLines } from '../../diffAnchor';
import { useGithubStore } from '../../stores/githubStore';
import { useProjectStore } from '../../stores/projectStore';
import { Icon } from '../terminal/Icon';
import { PendingRow } from '../ui/PendingRow';
import { ActionMenu } from '../ui/ActionMenu';
import { MenuDivider, MenuField, MenuItem } from '../ui/Menu';
import { SegmentedGroup } from '../ui/SegmentedGroup';

interface ReviewActionsProps {
  projectPath: string;
  detail: PullRequestDetail;
  /** Scroll the document to a pending comment and open it for editing. */
  onJumpToDraft: (draft: ReviewDraft) => void;
}

const METHODS: Array<{ value: MergeMethod; label: string }> = [
  { value: 'squash', label: 'Squash and merge' },
  { value: 'merge', label: 'Create a merge commit' },
  { value: 'rebase', label: 'Rebase and merge' },
];

/**
 * Pull request actions, in the chrome bar so all three panes reach them.
 * Verdicts stay inside the review menu: green and red on the bar would read as
 * added and removed, which is what they mean everywhere else here.
 */
export function ReviewActions({ projectPath, detail, onJumpToDraft }: ReviewActionsProps) {
  const drafts = useGithubStore((s) => s.drafts);
  const submitting = useGithubStore((s) => s.submitting);

  const [summary, setSummary] = useState('');
  const [method, setMethod] = useState<MergeMethod>('squash');
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [bypassRequested, setBypassRequested] = useState(false);
  const [merging, setMerging] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [closeComment, setCloseComment] = useState('');
  const [closing, setClosing] = useState(false);

  const isOpen = detail.state === 'open';
  const blockers = isOpen ? detail.merge.blockers : [];
  // bypassRequested outlives the row that set it: a reload that clears the
  // blockers hides the toggle without unsetting it.
  const bypass = detail.merge.canBypass && bypassRequested;
  const queue = detail.merge.queue;
  const viaQueue = queue != null && !bypass;
  const inQueue = queue != null && queue.stage !== 'idle';
  const offerDeleteBranch = queue == null;
  const checksUnfinished = detail.checksState === 'pending' || detail.checksState === 'failure';
  const queueLabel = leaving ? 'Removing…' : queue?.stage === 'queued' ? 'Queued' : 'Waiting for checks';
  const mergeLabel = merging ? (viaQueue ? 'Queuing…' : 'Merging…') : 'Merge';
  const submitLabel = viaQueue
    ? checksUnfinished
      ? 'Queue when checks pass'
      : 'Add to merge queue'
    : METHODS.find((m) => m.value === method)?.label;

  // Checked with the same function main uses, so the block is shown here
  // instead of arriving as a 422 after the send.
  const unplaceable = drafts.filter((d) => d.unplaceable).length;
  const problem = (event: ReviewEvent) => reviewSubmitProblem(event, summary, drafts.length, unplaceable);
  const commentProblem = problem('COMMENT');
  const changesProblem = problem('REQUEST_CHANGES');
  // An approval may be wordless, but it still carries the inline comments, so
  // a stranded one blocks it too.
  const approveProblem = problem('APPROVE');

  const submitReview = async (event: ReviewEvent) => {
    useGithubStore.getState().setSubmitting(true);
    try {
      const result = await window.api.github.submitReview(projectPath, detail.number, event, summary);
      if (!result.success) {
        useProjectStore.getState().addToast(result.error ?? 'Could not submit the review', 'error');
        return;
      }
      useProjectStore.getState().addToast('Review submitted', 'success');
      setSummary('');
      await useGithubStore.getState().reloadDetail(projectPath);
      // The sidebar's unsent count comes from the inbox, not the detail, so it
      // would keep advertising sent comments until the next poll.
      await useGithubStore.getState().loadInbox(projectPath);
    } finally {
      useGithubStore.getState().setSubmitting(false);
    }
  };

  const discardDraft = async (draft: ReviewDraft) => {
    await window.api.github.discardDraft(projectPath, draft.id);
    await useGithubStore.getState().loadDrafts(projectPath, detail.number);
  };

  const merge = async () => {
    const options: MergeOptions = viaQueue
      ? { via: 'queue' }
      : { via: 'direct', method, deleteBranch: offerDeleteBranch && deleteBranch, bypass };
    setMerging(true);
    try {
      const result = await window.api.github.mergePr(projectPath, detail.number, options);
      if (!result.success) {
        useProjectStore.getState().addToast(result.error ?? 'Merge failed', 'error');
        return;
      }
      const store = useGithubStore.getState();
      const inbox = store.loadInbox(projectPath);
      await store.reloadDetail(projectPath);
      const reloaded = useGithubStore.getState().detail;
      const stage = reloaded?.number === detail.number ? reloaded.merge.queue?.stage : undefined;
      useProjectStore.getState().addToast(mergedToast(options, detail.number, stage), 'success');
      await inbox;
    } finally {
      setMerging(false);
    }
  };

  const leaveQueue = () =>
    runPrAction(
      projectPath,
      setLeaving,
      () => window.api.github.leaveMergeQueue(projectPath, detail.number),
      'Could not leave the merge queue',
      `Took #${detail.number} out of the merge queue`,
    );

  const closePr = async () => {
    const closed = await runPrAction(
      projectPath,
      setClosing,
      () => window.api.github.closePr(projectPath, detail.number, closeComment),
      'Could not close the pull request',
      `Closed #${detail.number}`,
    );
    if (closed) setCloseComment('');
  };

  return (
    <SegmentedGroup>
      {drafts.length > 0 && <DraftsPopover drafts={drafts} onJump={onJumpToDraft} onDiscard={discardDraft} />}

      <ActionMenu label={submitting ? 'Submitting…' : 'Review'} disabled={submitting} accent={!isOpen}>
        {(close) => (
          <>
            <MenuField>
              <textarea
                rows={3}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="Summary"
                className="field resize-y"
              />
            </MenuField>
            <MenuDivider />
            <MenuItem
              label="Comment"
              hint={drafts.length > 0 ? `sends ${drafts.length}` : undefined}
              disabled={Boolean(commentProblem)}
              title={commentProblem ?? undefined}
              onClick={() => {
                close();
                void submitReview('COMMENT');
              }}
            />
            <MenuItem
              label="Approve"
              disabled={detail.isMine || Boolean(approveProblem)}
              title={
                detail.isMine ? 'GitHub does not allow approving your own pull request' : (approveProblem ?? undefined)
              }
              onClick={() => {
                close();
                void submitReview('APPROVE');
              }}
            />
            <MenuItem
              label="Request changes"
              disabled={detail.isMine || Boolean(changesProblem)}
              title={
                detail.isMine
                  ? 'GitHub does not allow requesting changes on your own pull request'
                  : (changesProblem ?? undefined)
              }
              onClick={() => {
                close();
                void submitReview('REQUEST_CHANGES');
              }}
            />
          </>
        )}
      </ActionMenu>

      {isOpen && (
        <ActionMenu key="close" label={closing ? 'Closing…' : 'Close'} disabled={closing}>
          {(close) => (
            <>
              <MenuField>
                <textarea
                  rows={3}
                  value={closeComment}
                  onChange={(e) => setCloseComment(e.target.value)}
                  placeholder="Comment"
                  className="field resize-y"
                />
              </MenuField>
              <MenuDivider />
              <MenuField>
                <button
                  type="button"
                  className="btn-secondary btn-compact w-full"
                  onClick={() => {
                    close();
                    void closePr();
                  }}
                >
                  Close pull request
                </button>
              </MenuField>
            </>
          )}
        </ActionMenu>
      )}

      {isOpen &&
        (inQueue ? (
          <ActionMenu key="queue" label={queueLabel} accent disabled={leaving}>
            {(close) => (
              <>
                <MenuNote>{queueSummary(queue, detail.baseRefName)}</MenuNote>
                <MenuDivider />
                <MenuField>
                  <button
                    type="button"
                    className="btn-secondary btn-compact w-full"
                    onClick={() => {
                      close();
                      void leaveQueue();
                    }}
                  >
                    {queue.stage === 'queued' ? 'Remove from queue' : 'Cancel auto-merge'}
                  </button>
                </MenuField>
              </>
            )}
          </ActionMenu>
        ) : (
          <ActionMenu
            key="merge"
            label={mergeLabel}
            accent
            disabled={merging || detail.merge.hardBlock != null}
            title={detail.merge.hardBlock ?? undefined}
          >
            {(close) => (
              <>
                {/* Advisory blockers still let the button through: branch
                  protection we cannot see may permit or forbid the merge. */}
                {blockers.length > 0 && (
                  <ul className="px-2.5 py-1.5 flex flex-col gap-1">
                    {blockers.map((blocker) => (
                      <li key={blocker} className="flex items-start gap-1.5 text-[13px] text-text-tertiary">
                        <Icon name="warning" className="w-3.5 h-3.5 shrink-0 mt-0.5 text-vcs-modified" />
                        {blocker}
                      </li>
                    ))}
                  </ul>
                )}
                {viaQueue && (
                  <MenuNote>{detail.baseRefName} merges through a merge queue, which picks the merge method</MenuNote>
                )}
                {detail.merge.canBypass && (
                  <MenuItem
                    label={queue ? 'Merge now, skipping the queue' : 'Merge without meeting requirements'}
                    selected={bypassRequested}
                    onClick={() => setBypassRequested(!bypassRequested)}
                  />
                )}
                {(blockers.length > 0 || viaQueue || detail.merge.canBypass) && <MenuDivider />}
                {!viaQueue &&
                  METHODS.map((m) => (
                    <MenuItem
                      key={m.value}
                      label={m.label}
                      selected={m.value === method}
                      onClick={() => setMethod(m.value)}
                    />
                  ))}
                {!viaQueue && <MenuDivider />}
                {offerDeleteBranch && (
                  <>
                    <MenuItem
                      label="Delete branch after merge"
                      selected={deleteBranch}
                      onClick={() => setDeleteBranch(!deleteBranch)}
                    />
                    <MenuDivider />
                  </>
                )}
                <MenuField>
                  <button
                    type="button"
                    className="btn-primary btn-compact w-full"
                    onClick={() => {
                      close();
                      void merge();
                    }}
                  >
                    {submitLabel}
                  </button>
                </MenuField>
              </>
            )}
          </ActionMenu>
        ))}
    </SegmentedGroup>
  );
}

async function runPrAction(
  projectPath: string,
  setBusy: (busy: boolean) => void,
  call: () => Promise<GithubActionResult>,
  failure: string,
  success: string,
): Promise<boolean> {
  setBusy(true);
  try {
    const result = await call();
    if (result.success) useProjectStore.getState().addToast(success, 'success');
    else useProjectStore.getState().addToast(result.error ?? failure, 'error');
    // A failure can follow a step that took effect, such as a close whose comment did not post.
    const store = useGithubStore.getState();
    await Promise.all([store.reloadDetail(projectPath), store.loadInbox(projectPath)]);
    return result.success;
  } finally {
    setBusy(false);
  }
}

/** `stage` is read after the reload, so the toast says what GitHub did rather than what was asked. */
function mergedToast(options: MergeOptions, number: number, stage: MergeQueueStage | undefined): string {
  if (options.via === 'direct') return `Merged #${number}`;
  if (stage === 'waiting') return `#${number} joins the merge queue when checks pass`;
  return `Added #${number} to the merge queue`;
}

function MenuNote({ children }: { children: ReactNode }) {
  return <p className="px-2.5 py-1.5 max-w-72 text-[13px] text-text-tertiary">{children}</p>;
}

function queueSummary(queue: MergeQueueStatus, base: string): string {
  if (queue.stage === 'waiting')
    return `Auto-merge is on: it joins the merge queue for ${base} once required checks pass`;
  switch (queue.entryState) {
    case 'AWAITING_CHECKS':
      return `In the merge queue for ${base}, which is running its checks`;
    case 'MERGEABLE':
      return `Passed the merge queue's checks and is about to merge into ${base}`;
    case 'UNMERGEABLE':
      return `The merge queue for ${base} cannot merge it and will remove it`;
    case 'LOCKED':
      return `Locked while the merge queue merges it into ${base}`;
    default:
      return `Waiting its turn in the merge queue for ${base}`;
  }
}

function DraftsPopover({
  drafts,
  onJump,
  onDiscard,
}: {
  drafts: ReviewDraft[];
  onJump: (draft: ReviewDraft) => void;
  onDiscard: (draft: ReviewDraft) => Promise<void>;
}) {
  return (
    <ActionMenu label={`${drafts.length} unsent`} dot>
      {(close) =>
        drafts.map((draft) => (
          <PendingRow
            key={draft.id}
            path={draft.path}
            line={describeLines(draft.startLine, draft.line)}
            body={draft.body}
            discardTitle="Discard this comment"
            /* A review goes up under the user's name, so anything they did not
               type is marked. The origin is caller-supplied, hence the clamp. */
            badge={
              draft.unplaceable ? (
                <span className="shrink-0 px-1 rounded bg-error/15 text-error">not in the diff</span>
              ) : draft.origin !== 'human' ? (
                <span className="shrink-0 px-1 rounded bg-ink/[0.08] text-text-secondary">
                  {draft.origin.slice(0, 16)}
                </span>
              ) : undefined
            }
            onJump={() => {
              close();
              onJump(draft);
            }}
            onDiscard={() => void onDiscard(draft)}
          />
        ))
      }
    </ActionMenu>
  );
}
