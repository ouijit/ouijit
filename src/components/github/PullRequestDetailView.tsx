import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PullRequestDetail, ReviewDraft } from '../../github/types';
import { partHolding, sectionKey } from '../../lens/lens';
import type { TaskWithWorkspace } from '../../types';
import { useGithubStore, RAIL_DEFAULT_WIDTH, RAIL_MIN_WIDTH, RAIL_MAX_WIDTH } from '../../stores/githubStore';
import { LensDialog } from '../dialogs/LensDialog';
import { ResizeHandle } from '../common/ResizeHandle';
import { treeFileOrder } from '../diff/DiffFileTree';
import { prSubjectKey } from '../../lens/subjectKeys';
import { useProjectLenses } from '../diff/useProjectLenses';
import { useLensSession } from '../diff/useLensSession';
import { useLensReveal } from '../diff/lensReveal';
import { scrollToSection, fileSelector } from '../diff/scrollToSection';
import { Tab, TabBar } from '../issues/Tabs';
import { DetailChrome } from '../issues/DetailChrome';
import { DiscussionSection } from './DiscussionSection';
import { FilesSection } from './FilesSection';
import { PullRequestRail } from './PullRequestRail';
import { ReviewActions } from './ReviewActions';
import { SummaryPane } from './SummaryPane';
import { stateBadge } from './prFormat';

interface PullRequestDetailViewProps {
  projectPath: string;
  detail: PullRequestDetail;
  linkedTask?: TaskWithWorkspace;
  openTaskLabel?: (task: TaskWithWorkspace) => string;
  onOpenTask: (task: TaskWithWorkspace) => void;
  onPromoteToTask: () => void;
}

type Pane = 'summary' | 'timeline' | 'code';

const QUEUE_POLL_MS = 30_000;

const PANES: Array<{ id: Pane; label: string }> = [
  { id: 'summary', label: 'Summary' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'code', label: 'Code' },
];

/**
 * One pull request: a chrome bar naming it, three panes, and the actions. Only
 * the Code pane has a file rail.
 */
export function PullRequestDetailView({
  projectPath,
  detail,
  linkedTask,
  openTaskLabel,
  onOpenTask,
  onPromoteToTask,
}: PullRequestDetailViewProps) {
  const detailLoading = useGithubStore((s) => s.detailLoading);
  const files = useGithubStore((s) => s.files);
  const diffs = useGithubStore((s) => s.diffs);
  const railWidth = useGithubStore((s) => s.railWidth);
  const collapsedGroups = useGithubStore((s) => s.collapsedGroups);
  const badge = stateBadge(detail);

  const paneRef = useRef<HTMLDivElement>(null);
  const [pane, setPane] = useState<Pane>('summary');

  useEffect(() => {
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [pane]);

  /** The rail navigates the document; it never filters it. */
  const scrollToFile = useCallback((path: string | null, group?: string, within?: string) => {
    const container = paneRef.current;
    if (!path) {
      if (container) container.scrollTop = 0;
      return;
    }
    useGithubStore.getState().setActiveSection(sectionKey(group, path));
    scrollToSection(container, fileSelector(path, group), within);
  }, []);

  /**
   * Outside a merge queue nothing polls GitHub, so hovering refresh is how to
   * find out whether there is anything to pull without paying for the whole
   * detail fetch. Re-asked on every hover: a cached answer would be exactly the
   * stale claim this avoids.
   */
  const [refreshTip, setRefreshTip] = useState<string | undefined>(undefined);
  const asking = useRef(false);

  const checkFreshness = useCallback(() => {
    if (detailLoading || asking.current) return;

    asking.current = true;
    setRefreshTip('Checking for changes…');
    void window.api.github
      .pullRequestFreshness(projectPath, detail.number)
      .then((remote) => {
        setRefreshTip(
          remote.headSha !== detail.headSha
            ? 'New commits — refresh to read them'
            : remote.updatedAt !== detail.updatedAt
              ? 'New activity — refresh to see it'
              : 'Up to date',
        );
      })
      // Silent: the button still refreshes, and a tooltip is the wrong place
      // to report that a network call failed.
      .catch(() => setRefreshTip(undefined))
      .finally(() => {
        asking.current = false;
      });
  }, [projectPath, detail.number, detail.headSha, detail.updatedAt, detailLoading]);

  // A merge queue merges or ejects on its own schedule, so a pull request
  // waiting on one is watched until it moves.
  const queueStage = detail.state === 'open' ? detail.merge.queue?.stage : undefined;
  const queueEntryState = detail.merge.queue?.entryState ?? null;
  useEffect(() => {
    if (queueStage !== 'queued' && queueStage !== 'waiting') return;
    const timer = setInterval(() => {
      if (document.hidden || useGithubStore.getState().detailLoading) return;
      void window.api.github
        .pullRequestFreshness(projectPath, detail.number)
        .then((remote) => {
          if (
            remote.state === 'OPEN' &&
            remote.queueEntryState === queueEntryState &&
            remote.updatedAt === detail.updatedAt
          ) {
            return;
          }
          const store = useGithubStore.getState();
          void Promise.all([store.reloadDetail(projectPath), store.loadInbox(projectPath)]);
        })
        .catch(() => undefined);
    }, QUEUE_POLL_MS);
    return () => clearInterval(timer);
  }, [projectPath, detail.number, detail.updatedAt, queueStage, queueEntryState]);

  // Clear it on a new pull request: the previous answer says nothing about it.
  useEffect(() => setRefreshTip(undefined), [detail.number, detail.headSha, detail.updatedAt]);

  // The jump is usually made from Summary or Timeline, where the code pane is
  // not mounted, so the draft waits for it.
  const [pendingDraft, setPendingDraft] = useState<{ id: string; path: string; line: number } | null>(null);

  const jumpToDraft = useCallback((draft: ReviewDraft) => {
    setPane('code');
    setPendingDraft({ id: draft.id, path: draft.path, line: draft.line });
  }, []);

  const [lensesOpen, setLensesOpen] = useState(false);
  const openLenses = useCallback(() => setLensesOpen(true), []);

  const lenses = useProjectLenses(projectPath);

  // Ordered from the file list, not the diffs, so arriving batches do not
  // rebuild it.
  const fileOrder = useMemo(() => treeFileOrder(files), [files]);

  const lens = useLensSession(
    {
      projectPath,
      key: prSubjectKey(detail.number),
      revision: detail.headSha,
      read: () => window.api.github.lens(projectPath, detail.number, detail.headSha),
      write: (lensId) => window.api.github.runLens(projectPath, detail.number, lensId),
    },
    diffs,
    fileOrder,
  );

  const shown = lens.shown;

  const revealing = useLensReveal(lens.landed, paneRef);

  useEffect(() => {
    if (pane !== 'code' || !pendingDraft) return;
    const part = partHolding(shown, diffs.get(pendingDraft.path), pendingDraft.path, pendingDraft.line);
    scrollToFile(pendingDraft.path, part, `[data-draft-id="${pendingDraft.id}"]`);
    setPendingDraft(null);
  }, [pane, pendingDraft, scrollToFile, shown, diffs]);

  /**
   * `shown` is a fresh array every time a batch of diffs lands, and keying the
   * observer effect on it rebuilds it over every anchor in the pane each time.
   */
  const anchorShape = useMemo(
    () =>
      shown
        ? shown.map((group) => `${group.id}\t${group.slices.map((s) => s.path).join(',')}`).join('\n')
        : fileOrder.join('\n'),
    [shown, fileOrder],
  );

  /**
   * Written straight to the store: this fires on scroll, and component state would
   * re-render the whole diff to move a highlight. Observes the placeholder
   * wrappers, which exist whether or not their file has mounted.
   */
  useEffect(() => {
    const container = paneRef.current;
    if (pane !== 'code' || !container || typeof IntersectionObserver === 'undefined') return;

    const anchors = Array.from(container.querySelectorAll<HTMLElement>('[data-path]')).filter(
      (anchor) => !anchor.parentElement?.closest('[data-path]'),
    );
    if (anchors.length === 0) return;

    const onScreen = new Set<HTMLElement>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const anchor = entry.target as HTMLElement;
          if (entry.isIntersecting) onScreen.add(anchor);
          else onScreen.delete(anchor);
        }
        // The topmost visible file is the one being read, even when it runs off
        // the top of the pane.
        let topmost: HTMLElement | null = null;
        let highest = Infinity;
        for (const anchor of onScreen) {
          const top = anchor.getBoundingClientRect().top;
          if (top < highest) {
            highest = top;
            topmost = anchor;
          }
        }
        // The part it sits in, not just the file: the same file three parts down
        // is a different place in the reading.
        if (topmost?.dataset.path) {
          const group = topmost.closest<HTMLElement>('[data-group]')?.dataset.group;
          useGithubStore.getState().setActiveSection(sectionKey(group, topmost.dataset.path));
        }
      },
      // Only the top band of the pane counts, or the last file of a long scroll
      // claims the mark from the bottom of the screen.
      { root: container, rootMargin: '0px 0px -60% 0px' },
    );
    for (const anchor of anchors) observer.observe(anchor);
    return () => observer.disconnect();
  }, [pane, anchorShape, collapsedGroups]);

  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0">
      <DetailChrome
        icon={badge.icon}
        tone={badge.tone}
        title={detail.title}
        url={detail.url}
        busy={detailLoading}
        onRefresh={() => void useGithubStore.getState().reloadDetail(projectPath)}
        refreshTip={refreshTip}
        onRefreshHover={checkFreshness}
        actions={<ReviewActions projectPath={projectPath} detail={detail} onJumpToDraft={jumpToDraft} />}
        tabs={
          <TabBar className="mx-auto shrink-0 self-stretch items-center">
            {PANES.map((p) => (
              <Tab
                key={p.id}
                active={pane === p.id}
                count={p.id === 'code' ? detail.changedFiles : undefined}
                onClick={() => setPane(p.id)}
              >
                {p.label}
              </Tab>
            ))}
          </TabBar>
        }
      />

      <div className="flex flex-1 min-h-0">
        {pane === 'code' && (
          <>
            <PullRequestRail
              width={railWidth}
              detail={detail}
              files={files}
              onSelect={scrollToFile}
              lens={lens}
              lenses={lenses}
              onOpenLenses={openLenses}
              revealing={revealing}
            />
            <ResizeHandle
              width={railWidth}
              onWidth={(width) => useGithubStore.getState().setRailWidth(width)}
              min={RAIL_MIN_WIDTH}
              max={RAIL_MAX_WIDTH}
              defaultWidth={RAIL_DEFAULT_WIDTH}
              label="Resize the changed files"
            />
          </>
        )}
        <div ref={paneRef} className={`flex-1 min-w-0 overflow-y-auto ${pane === 'code' ? 'diff-well' : ''}`}>
          {pane === 'summary' ? (
            <SummaryPane
              projectPath={projectPath}
              detail={detail}
              linkedTask={linkedTask}
              openTaskLabel={openTaskLabel}
              onOpenTask={onOpenTask}
              onPromoteToTask={onPromoteToTask}
            />
          ) : pane === 'timeline' ? (
            <DiscussionSection projectPath={projectPath} detail={detail} />
          ) : (
            <FilesSection
              projectPath={projectPath}
              detail={detail}
              order={fileOrder}
              groups={lens.shown}
              revealing={revealing}
            />
          )}
        </div>
      </div>

      {lensesOpen && (
        <LensDialog
          projectPath={projectPath}
          onRun={(picked) => void lens.run(picked)}
          running={lens.writing?.id ?? null}
          onClose={() => setLensesOpen(false)}
        />
      )}
    </div>
  );
}
