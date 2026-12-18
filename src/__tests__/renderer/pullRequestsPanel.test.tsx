import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';

import { PullRequestsPanel } from '../../components/github/PullRequestsPanel';
import { activateTask } from '../../components/navigation';
import { useAppStore } from '../../stores/appStore';
import { lensOnFile } from '../lensFixtures';
import { useGithubStore } from '../../stores/githubStore';
import { usePanelStore } from '../../stores/panelStore';
import { useProjectStore } from '../../stores/projectStore';
import type { MergeQueueStatus, MergeStatus } from '../../github/types';
import { pr, inbox, detail, merge, issue, issueDetail, issueList, task } from './githubFixtures';
import { seedProject } from './seedProject';

vi.mock('electron-log/renderer', () => ({
  default: { scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

vi.mock('../../components/navigation', async () => {
  const actual = await vi.importActual<typeof import('../../components/navigation')>('../../components/navigation');
  return { ...actual, activateTask: vi.fn().mockResolvedValue(undefined) };
});

const PROJECT = '/work/alpha';

describe('PullRequestsPanel', () => {
  beforeEach(() => {
    cleanup();
    // The mocked api is module-level in the renderer setup, so call records
    // carry across tests unless they're cleared here.
    vi.clearAllMocks();
    useGithubStore.getState().reset();
    usePanelStore.setState(usePanelStore.getInitialState());
    useGithubStore.setState({ projectPath: null });
    useProjectStore.setState({ toasts: [] });
    useAppStore.setState({ activeProjectData: { path: PROJECT, name: 'Alpha' } });
    vi.mocked(window.api.github.availability).mockResolvedValue({
      available: true,
      identity: { host: 'github.com', owner: 'o', repo: 'r' },
    });
    vi.mocked(window.api.github.inbox).mockResolvedValue(inbox());
    vi.mocked(window.api.github.issues).mockResolvedValue(issueList());
    vi.mocked(window.api.github.onDraftsChanged).mockReturnValue(() => {});
    vi.mocked(window.api.lens.onChanged).mockReturnValue(() => {});
    // clearAllMocks resets call records but keeps implementations, so a test
    // that stubs these leaves its stub behind for every test after it.
    vi.mocked(window.api.github.drafts).mockResolvedValue([]);
    vi.mocked(window.api.github.lens).mockResolvedValue(lensOnFile(null));
    vi.mocked(window.api.github.pullRequestFiles).mockResolvedValue({ files: [], fromGit: false });
  });

  /**
   * A zustand selector must not build the object it returns: a fresh object
   * never compares equal to the last, so the view re-renders until React tears
   * it down with "Maximum update depth exceeded". The issue→task lookup is the
   * one that invites it, and mounting with tasks present is what exposes it.
   */
  test('mounts without a render loop when tasks are present', async () => {
    seedProject(PROJECT, { tasks: [task({ taskNumber: 1, githubIssueNumber: 7 }), task({ taskNumber: 2 })] });

    const errors: unknown[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args[0]));

    render(<PullRequestsPanel projectPath={PROJECT} />);

    await waitFor(() => {
      expect(window.api.github.inbox).toHaveBeenCalledWith(PROJECT);
    });

    const loopError = errors.find((e) => String(e).includes('Maximum update depth'));
    expect(loopError).toBeUndefined();
    spy.mockRestore();
  });

  test('groups the sidebar and only shows groups with rows', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({
        needsReview: [pr({ number: 1, title: 'Needs a look', reviewRequested: true })],
        mine: [pr({ number: 2, title: 'Mine to land', isMine: true, author: 'me' })],
      }),
    );

    render(<PullRequestsPanel projectPath={PROJECT} />);

    expect(await screen.findByText('Needs a look')).toBeTruthy();
    expect(screen.getByText('Mine to land')).toBeTruthy();
    expect(screen.getByText('Needs your review')).toBeTruthy();
    expect(screen.getByText('Authored')).toBeTruthy();
    // No PRs landed in the third bucket, so its header must not render.
    expect(screen.queryByText('Everything else')).toBeNull();
  });

  /**
   * A broken or missing avatar URL must not leave a hole in the row: the
   * fallback is the initial, so every person is still distinguishable.
   */
  test('rows carry an avatar, and fall back to the initial without one', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({
        needsReview: [
          pr({ number: 1, title: 'With a face', author: 'octo', authorAvatarUrl: 'https://x/a.png' }),
          pr({ number: 2, title: 'Without one', author: 'ghost' }),
        ],
      }),
    );

    render(<PullRequestsPanel projectPath={PROJECT} />);
    await screen.findByText('With a face');

    const image = document.querySelector('img[src^="https://x/a.png"]') as HTMLImageElement | null;
    expect(image).not.toBeNull();
    // Requested at twice the rendered size, and without a referrer.
    expect(image!.src).toContain('s=32');
    expect(image!.getAttribute('referrerpolicy')).toBe('no-referrer');

    expect(screen.getByTitle('ghost').textContent).toBe('G');
  });

  test('shows a spinner on a first load, not on a refresh', async () => {
    let release!: (value: InboxResult) => void;
    vi.mocked(window.api.github.inbox).mockReturnValueOnce(
      new Promise<InboxResult>((resolve) => {
        release = resolve;
      }),
    );

    render(<PullRequestsPanel projectPath={PROJECT} />);

    // First load: nothing to show yet, so placeholders stand in.
    expect(await screen.findByLabelText('Loading pull requests')).toBeTruthy();

    release(inbox({ mine: [pr({ number: 3, title: 'Already on screen', isMine: true })] }));
    expect(await screen.findByText('Already on screen')).toBeTruthy();
    expect(screen.queryByLabelText('Loading pull requests')).toBeNull();

    // Refresh: the row the user is reading stays put. Replacing it with
    // placeholders would throw away content to announce a re-fetch that the
    // spinning button already reports.
    vi.mocked(window.api.github.inbox).mockReturnValueOnce(new Promise<InboxResult>(() => {}));
    fireEvent.click(screen.getByTitle('Refresh'));

    await waitFor(() => {
      expect(window.api.github.inbox).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText('Already on screen')).toBeTruthy();
    expect(screen.queryByLabelText('Loading pull requests')).toBeNull();
  });

  test('offers a retry when the fetch fails', async () => {
    vi.mocked(window.api.github.inbox).mockRejectedValueOnce(new Error('Could not reach GitHub.'));

    render(<PullRequestsPanel projectPath={PROJECT} />);

    expect(await screen.findByText('Could not reach GitHub.')).toBeTruthy();

    vi.mocked(window.api.github.inbox).mockResolvedValueOnce(
      inbox({ mine: [pr({ number: 4, title: 'Back after retry', isMine: true })] }),
    );
    fireEvent.click(screen.getByText('Try again'));

    expect(await screen.findByText('Back after retry')).toBeTruthy();
  });

  test('a linked issue row names the task tracking it', async () => {
    vi.mocked(window.api.github.issues).mockResolvedValue(
      issueList({ open: [issue({ number: 12, title: 'Something is broken' })] }),
    );
    const linked = task({ taskNumber: 7, githubIssueNumber: 12, status: 'in_progress' });
    seedProject(PROJECT, { tasks: [linked] });

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Issues'));

    // The row names the task and is the way into it.
    fireEvent.click(await screen.findByText('T-7'));
    await waitFor(() => {
      expect(activateTask).toHaveBeenCalledWith({ path: PROJECT, name: 'Alpha' }, linked);
    });
  });

  /**
   * An issue opens in the same chrome a pull request does, rather than in a
   * browser.
   */
  test('an issue opens in the panel and takes a comment', async () => {
    vi.mocked(window.api.github.issues).mockResolvedValue(
      issueList({ open: [issue({ number: 12, title: 'Something is broken' })] }),
    );
    vi.mocked(window.api.github.issue).mockResolvedValue(
      issueDetail({
        number: 12,
        title: 'Something is broken',
        body: 'it throws on startup',
        assignees: ['someone'],
        timeline: [
          {
            id: 'c1',
            kind: 'comment',
            author: 'other',
            body: 'I can reproduce this',
            createdAt: '2026-07-02T00:00:00.000Z',
          },
        ],
      }),
    );
    vi.mocked(window.api.github.comment).mockResolvedValue({ success: true });

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Issues'));
    fireEvent.click(await screen.findByText('Something is broken'));

    await waitFor(() => {
      expect(window.api.github.issue).toHaveBeenCalledWith(PROJECT, 12);
    });
    // Nothing opened a browser: the point is that it reads here.
    expect(window.api.openExternal).not.toHaveBeenCalled();

    // The body and the thread, not just a count of them.
    expect(await screen.findByText('it throws on startup')).toBeTruthy();
    expect(screen.getByText('I can reproduce this')).toBeTruthy();
    expect(screen.getByText('1 comment')).toBeTruthy();

    // The list stays put behind it, the way it does for a pull request.
    expect(screen.getAllByText('Something is broken').length).toBeGreaterThan(1);

    const box = screen.getByPlaceholderText('Leave a comment');
    fireEvent.change(box, { target: { value: 'me too' } });
    fireEvent.click(screen.getByText('Comment'));
    await waitFor(() => {
      expect(window.api.github.comment).toHaveBeenCalledWith(PROJECT, 12, 'me too');
    });
  });

  /**
   * A pull request checked out locally and the task holding that checkout are
   * the same work, so the summary offers the way into it rather than only
   * naming it.
   */
  test('a checked-out pull request opens its task from the summary', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ mine: [pr({ number: 42, title: 'Half landed', isMine: true })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail({ number: 42, isMine: true }));
    const linked = task({ taskNumber: 3, githubPrNumber: 42, status: 'in_review' });
    seedProject(PROJECT, { tasks: [linked] });

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Half landed'));

    expect(await screen.findByText('In Review')).toBeTruthy();
    fireEvent.click(screen.getAllByText('T-3')[0]);
    await waitFor(() => {
      expect(activateTask).toHaveBeenCalledWith({ path: PROJECT, name: 'Alpha' }, linked);
    });
  });

  test('an unlinked issue offers to create a task', async () => {
    vi.mocked(window.api.github.issues).mockResolvedValue(
      issueList({ open: [issue({ number: 13, title: 'Needs doing', body: '' })] }),
    );
    vi.mocked(window.api.github.taskFromIssue).mockResolvedValue({ success: true, taskNumber: 9 });

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Issues'));
    fireEvent.click(await screen.findByText('Create task'));

    await waitFor(() => {
      expect(window.api.github.taskFromIssue).toHaveBeenCalledWith(PROJECT, 13);
    });
  });

  /**
   * One document: every pane is present at once, so the action bar is reachable
   * from all of them.
   */
  test('the panes switch and the actions stay in the chrome', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look', reviewRequested: true })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail());

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));

    // Lands on the summary: what the change claims to be, before the diff.
    for (const pane of ['Summary', 'Timeline', 'Code']) {
      expect(await screen.findByText(pane)).toBeTruthy();
    }
    expect(await screen.findByText('why this change exists')).toBeTruthy();
    expect(screen.getByText('Ready for review')).toBeTruthy();

    // The list stays put behind it, so the queue is never lost.
    expect(screen.getByText('Please look')).toBeTruthy();

    // Both terminal actions sit in the chrome, reachable from every pane.
    expect(screen.getByText('Review')).toBeTruthy();
    expect(screen.getByText('Merge')).toBeTruthy();

    // The verdicts live in the review menu rather than as three loud buttons.
    fireEvent.click(screen.getByText('Review'));
    expect(screen.getByText('Request changes')).toBeTruthy();
    fireEvent.click(screen.getByText('Approve'));
    await waitFor(() => {
      expect(window.api.github.submitReview).toHaveBeenCalledWith(PROJECT, 5, 'APPROVE', '');
    });
  });

  /**
   * A section that counts entries has to render them. Counting the timeline's
   * comments and rendering only the composer means posting one bumps the count
   * and shows nothing.
   */
  test('the comments section shows the comments it counts', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(
      detail({
        timeline: [
          {
            id: 'c1',
            kind: 'comment',
            author: 'someone',
            body: 'this needs a second look',
            createdAt: '2026-07-02T00:00:00.000Z',
          },
          {
            id: 'e1',
            kind: 'event',
            author: 'someone',
            body: '',
            eventType: 'reopened',
            createdAt: '2026-07-02T00:00:00.000Z',
          },
        ],
      }),
    );

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));

    expect(await screen.findByText('this needs a second look')).toBeTruthy();
    // One comment, not two: the reopen event is timeline furniture.
    expect(screen.getByText('1 comment')).toBeTruthy();
    expect(screen.queryByText('reopened')).toBeNull();

    // The timeline pane carries both.
    fireEvent.click(screen.getByText('Timeline'));
    expect(await screen.findByText('reopened')).toBeTruthy();
    expect(screen.getByText('this needs a second look')).toBeTruthy();
  });

  /**
   * git emits no hunks for a binary file, which is not the same as an empty
   * diff. Read as one, a pull request that changed an image says "No diff
   * available" and shows nothing at all.
   */
  test('an image in the diff renders both versions instead of an empty diff', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail());
    vi.mocked(window.api.github.pullRequestFiles).mockResolvedValue({
      files: [{ path: 'assets/logo.png', status: 'M', additions: 0, deletions: 0 }],
      fromGit: false,
    });
    vi.mocked(window.api.github.pullRequestFileDiff).mockResolvedValue({
      path: 'assets/logo.png',
      hunks: [],
      binary: true,
    });
    vi.mocked(window.api.github.pullRequestFileVersions).mockResolvedValue({
      before: { byteSize: 2048, base64: 'YmVmb3Jl' },
      after: { byteSize: 4096, base64: 'YWZ0ZXI=' },
    });

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));
    fireEvent.click(await screen.findByText('Code'));

    const before = (await screen.findByAltText('Before')) as HTMLImageElement;
    const after = screen.getByAltText('After') as HTMLImageElement;
    expect(before.src).toBe('data:image/png;base64,YmVmb3Jl');
    expect(after.src).toBe('data:image/png;base64,YWZ0ZXI=');

    expect(screen.getByText('2.0 KB')).toBeTruthy();
    expect(screen.getByText('4.0 KB')).toBeTruthy();
    expect(screen.queryByText('No diff available')).toBeNull();
  });

  /**
   * Refreshing must not null the detail and the file list on the way. Written
   * as a reopen, every review submitted, comment posted and poll tick tears the
   * document down to a spinner and rebuilds it — the page flashing blank on
   * every write.
   */
  test('submitting a review refreshes in place instead of blanking the page', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );

    let finishReload: ((detail: PullRequestDetail) => void) | undefined;
    vi.mocked(window.api.github.pullRequest)
      .mockResolvedValueOnce(detail())
      .mockImplementationOnce(
        () =>
          new Promise<PullRequestDetail>((resolve) => {
            finishReload = resolve;
          }),
      );
    vi.mocked(window.api.github.submitReview).mockResolvedValue({ success: true });

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));
    expect(await screen.findByText('why this change exists')).toBeTruthy();

    fireEvent.click(screen.getByText('Review'));
    fireEvent.click(screen.getByText('Approve'));
    await waitFor(() => {
      expect(window.api.github.submitReview).toHaveBeenCalled();
      expect(window.api.github.pullRequest).toHaveBeenCalledTimes(2);
    });

    // The refresh is in flight. What you were reading is still on screen.
    expect(screen.getByText('why this change exists')).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Loading pull request' })).toBeNull();

    finishReload?.(detail({ body: 'why this change exists, revised' }));
    expect(await screen.findByText('why this change exists, revised')).toBeTruthy();
  });

  /**
   * Deleting asks first, and is only offered where GitHub says the viewer may
   * do it — `viewerCanDelete` rather than a login comparison, which would miss
   * a maintainer's right to delete someone else's comment.
   */
  test('a comment can be opened on github and deleted, once confirmed', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(
      detail({
        timeline: [
          {
            id: 'c1',
            kind: 'comment',
            author: 'me',
            body: 'mine to delete',
            createdAt: '2026-07-02T00:00:00.000Z',
            url: 'https://github.com/o/r/pull/5#issuecomment-1',
            databaseId: 991,
            viewerCanDelete: true,
          },
          {
            id: 'c2',
            kind: 'comment',
            author: 'someone',
            body: 'not mine',
            createdAt: '2026-07-02T00:00:00.000Z',
            url: 'https://github.com/o/r/pull/5#issuecomment-2',
            databaseId: 992,
            viewerCanDelete: false,
          },
        ],
      }),
    );

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));
    expect(await screen.findByText('mine to delete')).toBeTruthy();

    // Both comments link out; only the deletable one offers deletion.
    expect(screen.getAllByText('View on GitHub')).toHaveLength(2);
    expect(screen.getAllByText('Delete')).toHaveLength(1);

    fireEvent.click(screen.getAllByText('View on GitHub')[0]);
    expect(window.api.openExternal).toHaveBeenCalledWith('https://github.com/o/r/pull/5#issuecomment-1');

    // Asking first: the click arms the confirmation rather than deleting.
    fireEvent.click(screen.getByText('Delete'));
    expect(await screen.findByText('Delete this comment?')).toBeTruthy();
    expect(window.api.github.deleteComment).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.queryByText('Delete this comment?')).toBeNull();

    fireEvent.click(screen.getByText('Delete'));
    fireEvent.click(await screen.findByText('Delete'));
    await waitFor(() => {
      expect(window.api.github.deleteComment).toHaveBeenCalledWith(PROJECT, 'issue', 991);
    });
  });

  /**
   * The rule the refresh design rests on: a local write costs a local read and
   * nothing else. Widened into a refetch of the inbox, the issues and the open
   * pull request, an agent filing twenty comments costs eighty network round
   * trips against a rate limit shared with everything else using the token.
   */
  test('a draft written elsewhere refreshes drafts, and nothing else', async () => {
    let notify!: (payload: { projectPath: string; prNumber: number }) => void;
    vi.mocked(window.api.github.onDraftsChanged).mockImplementation((cb) => {
      notify = cb;
      return () => {};
    });
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail());

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));
    await waitFor(() => expect(window.api.github.drafts).toHaveBeenCalled());

    vi.mocked(window.api.github.inbox).mockClear();
    vi.mocked(window.api.github.issues).mockClear();
    vi.mocked(window.api.github.pullRequest).mockClear();
    vi.mocked(window.api.github.drafts).mockClear();

    notify({ projectPath: PROJECT, prNumber: 5 });

    // With the head being read, so a draft written against an earlier one is
    // followed into it rather than coming back anchored where it no longer is.
    await waitFor(() =>
      expect(window.api.github.drafts).toHaveBeenCalledWith(PROJECT, 5, { baseSha: 'aaa', headSha: 'bbb' }),
    );
    expect(window.api.github.inbox).not.toHaveBeenCalled();
    expect(window.api.github.issues).not.toHaveBeenCalled();
    expect(window.api.github.pullRequest).not.toHaveBeenCalled();
  });

  /** A notification about a pull request you are not reading costs nothing. */
  test('a draft written on another pull request is ignored', async () => {
    let notify!: (payload: { projectPath: string; prNumber: number }) => void;
    vi.mocked(window.api.github.onDraftsChanged).mockImplementation((cb) => {
      notify = cb;
      return () => {};
    });
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail());

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));
    await waitFor(() => expect(window.api.github.drafts).toHaveBeenCalled());
    vi.mocked(window.api.github.drafts).mockClear();

    notify({ projectPath: PROJECT, prNumber: 99 });

    await Promise.resolve();
    expect(window.api.github.drafts).not.toHaveBeenCalled();
  });

  /**
   * Twelve agent-written comments and twelve you typed must not look the same
   * in a queue you are about to send under your own name.
   */
  test('a draft written by something else is labelled in the unsent list, which jumps to it to read', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail());
    vi.mocked(window.api.github.drafts).mockResolvedValue([
      {
        id: 'd1',
        projectPath: PROJECT,
        prNumber: 5,
        path: 'src/api.ts',
        line: 12,
        side: 'RIGHT',
        body: 'this can throw',
        createdAt: '2026-07-02T00:00:00.000Z',
        origin: 'claude',
      },
      {
        id: 'd2',
        projectPath: PROJECT,
        prNumber: 5,
        path: 'src/api.ts',
        line: 20,
        side: 'RIGHT',
        body: 'mine',
        createdAt: '2026-07-02T00:00:00.000Z',
        origin: 'human',
      },
    ]);
    vi.mocked(window.api.github.pullRequestFiles).mockResolvedValue({
      files: [{ path: 'src/api.ts', status: 'M', additions: 2, deletions: 0 }],
      fromGit: false,
    });
    vi.mocked(window.api.github.pullRequestFileDiff).mockResolvedValue({
      path: 'src/api.ts',
      hunks: [12, 20].map((line) => ({
        header: `@@ -${line},1 +${line},1 @@`,
        lines: [{ type: 'addition' as const, content: `line ${line}`, newLineNo: line }],
      })),
    });

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));

    // Unsent comments are enough to send as a review; asking for changes takes words.
    await screen.findByText('2 unsent');
    fireEvent.click(screen.getByText('Review'));
    expect((await screen.findByText('Comment')).closest('button')?.disabled).toBe(false);
    expect(screen.getByText('Request changes').closest('button')?.disabled).toBe(true);
    fireEvent.click(screen.getByText('Review'));

    fireEvent.click(await screen.findByText('2 unsent'));
    expect(await screen.findByText('claude')).toBeTruthy();
    // The one you typed carries no badge — only what you did not write is named.
    expect(screen.queryByText('human')).toBeNull();

    const scrolled: Element[] = [];
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    try {
      fireEvent.click(screen.getByText('this can throw'));
      await waitFor(() => expect(scrolled.some((el) => el.matches('[data-draft-id="d1"]'))).toBe(true));
      expect(screen.queryByText('Update comment')).toBeNull();
    } finally {
      scroll.mockRestore();
    }
  });

  /**
   * The number is what gets pasted and quoted elsewhere, so it is also the way
   * out to GitHub — not only the unlabelled glyph in the chrome.
   */
  test('the pull request number opens it on github', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail());

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));

    const link = await screen.findByTitle('Open #5 on GitHub');
    fireEvent.click(link);
    expect(window.api.openExternal).toHaveBeenCalledWith('https://github.com/o/r/pull/5');
  });

  test('you cannot approve your own pull request', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ mine: [pr({ number: 8, title: 'Mine', isMine: true })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail({ number: 8, isMine: true }));

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Mine'));
    fireEvent.click(await screen.findByText('Review'));

    // A Comment review with nothing in it is refused, so with no unsent
    // comments it waits on a summary rather than on authorship.
    expect(screen.getByText('Comment').closest('button')?.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Summary'), { target: { value: 'looks fine to me' } });
    expect(screen.getByText('Comment').closest('button')?.disabled).toBe(false);

    // Approving your own is GitHub's rule, and no summary makes it allowed.
    expect(screen.getByText('Approve').closest('button')?.disabled).toBe(true);
    expect(screen.getByText('Request changes').closest('button')?.disabled).toBe(true);
  });

  test('bypass is offered when protection blocks a merge the viewer may force', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ others: [pr({ number: 7, title: 'Held by protection' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(
      detail({
        number: 7,
        merge: merge({ stateStatus: 'BLOCKED', blockers: ['Blocked by a branch protection rule'], canBypass: true }),
      }),
    );

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Held by protection'));

    fireEvent.click(await screen.findByText('Merge'));
    fireEvent.click(screen.getByText('Merge without meeting requirements'));
    // The chosen method names both its menu row and the button that commits it.
    fireEvent.click(screen.getAllByText('Squash and merge').at(-1)!);

    await waitFor(() => {
      expect(window.api.github.mergePr).toHaveBeenCalledWith(PROJECT, 7, {
        via: 'direct',
        method: 'squash',
        deleteBranch: true,
        bypass: true,
      });
    });
  });

  test('a pull request closes from its comment box, with what is typed as the closing comment', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(inbox({ others: [pr({ number: 7, title: 'Not needed' })] }));
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail({ number: 7 }));

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Not needed'));
    expect(await screen.findByText('Close pull request')).toBeTruthy();
    expect(screen.queryByText('Close', { selector: 'button' })).toBeNull();

    fireEvent.change(screen.getByPlaceholderText('Leave a comment'), { target: { value: 'Superseded by #9' } });
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail({ number: 7, state: 'closed' }));
    fireEvent.click(screen.getByText('Close with comment'));

    await waitFor(() => {
      expect(useProjectStore.getState().toasts.map((t) => t.message)).toEqual(['Closed #7']);
    });
    expect(window.api.github.closePr).toHaveBeenCalledWith(PROJECT, 7, 'Superseded by #9');
    expect(window.api.github.comment).not.toHaveBeenCalled();
    expect((screen.getByPlaceholderText('Leave a comment') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText('Close pull request')).toBeNull();
    expect(screen.queryByText('Merge')).toBeNull();
  });

  describe('on a base branch with a merge queue', () => {
    const queueMerge = (queue: MergeQueueStatus, over: Partial<MergeStatus> = {}): MergeStatus =>
      merge({ stateStatus: 'BLOCKED', queue, ...over });

    test('queues rather than merges, then shows it waiting and can cancel it', async () => {
      vi.mocked(window.api.github.inbox).mockResolvedValue(inbox({ others: [pr({ number: 7, title: 'Queue me' })] }));
      vi.mocked(window.api.github.pullRequest).mockResolvedValue(
        detail({
          number: 7,
          checksState: 'pending',
          merge: queueMerge({ stage: 'idle', entryState: null }, { blockers: ['Checks are still running'] }),
        }),
      );

      render(<PullRequestsPanel projectPath={PROJECT} />);
      fireEvent.click(await screen.findByText('Queue me'));
      fireEvent.click(await screen.findByText('Merge'));

      expect(screen.getByText('main merges through a merge queue, which picks the merge method')).toBeTruthy();
      expect(screen.queryByText('Squash and merge')).toBeNull();
      expect(screen.queryByText('Delete branch after merge')).toBeNull();

      vi.mocked(window.api.github.pullRequest).mockResolvedValue(
        detail({ number: 7, checksState: 'pending', merge: queueMerge({ stage: 'waiting', entryState: null }) }),
      );
      fireEvent.click(screen.getByText('Queue when checks pass'));

      await waitFor(() => {
        expect(useProjectStore.getState().toasts.map((t) => t.message)).toEqual([
          '#7 joins the merge queue when checks pass',
        ]);
      });
      expect(window.api.github.mergePr).toHaveBeenCalledWith(PROJECT, 7, { via: 'queue' });
      expect(screen.getByText('Joins the merge queue when checks pass')).toBeTruthy();

      fireEvent.click(await screen.findByText('Waiting for checks'));
      fireEvent.click(screen.getByText('Cancel auto-merge'));
      await waitFor(() => expect(window.api.github.leaveMergeQueue).toHaveBeenCalledWith(PROJECT, 7));
    });

    test('a queued pull request says so, follows the queue, and can be taken out', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      try {
        vi.mocked(window.api.github.inbox).mockResolvedValue(
          inbox({ others: [pr({ number: 7, title: 'In line', inMergeQueue: true })] }),
        );
        vi.mocked(window.api.github.pullRequest).mockResolvedValue(
          detail({
            number: 7,
            inMergeQueue: true,
            merge: queueMerge({ stage: 'queued', entryState: 'AWAITING_CHECKS' }),
          }),
        );

        render(<PullRequestsPanel projectPath={PROJECT} />);
        fireEvent.click(await screen.findByText('In line'));

        expect(await screen.findByText('In the merge queue')).toBeTruthy();
        fireEvent.click(screen.getByText('Queued', { selector: 'button' }));
        expect(screen.getByText('In the merge queue for main, which is running its checks')).toBeTruthy();
        expect(screen.queryByText('Merge')).toBeNull();
        fireEvent.click(screen.getByText('Remove from queue'));
        await waitFor(() => expect(window.api.github.leaveMergeQueue).toHaveBeenCalledWith(PROJECT, 7));

        const fetches = vi.mocked(window.api.github.pullRequest).mock.calls.length;
        vi.mocked(window.api.github.pullRequestFreshness).mockResolvedValue({
          headSha: 'bbb',
          updatedAt: '2026-07-02T00:00:00.000Z',
          state: 'OPEN',
          isDraft: false,
          queueEntryState: 'AWAITING_CHECKS',
        });
        await vi.advanceTimersByTimeAsync(30_000);
        expect(window.api.github.pullRequestFreshness).toHaveBeenCalled();
        expect(vi.mocked(window.api.github.pullRequest).mock.calls.length).toBe(fetches);

        vi.mocked(window.api.github.pullRequestFreshness).mockResolvedValue({
          headSha: 'bbb',
          updatedAt: '2026-07-03T00:00:00.000Z',
          state: 'MERGED',
          isDraft: false,
          queueEntryState: null,
        });
        vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail({ number: 7, state: 'merged' }));
        await vi.advanceTimersByTimeAsync(30_000);
        await waitFor(() => expect(screen.queryByText('Queued', { selector: 'button' })).toBeNull());
        expect(screen.getAllByText('Merged').length).toBeGreaterThan(0);
      } finally {
        vi.useRealTimers();
      }
    });

    test('an open queue menu closes when the queue moves, rather than turning into a merge menu', async () => {
      const queued = detail({
        number: 7,
        inMergeQueue: true,
        merge: queueMerge({ stage: 'queued', entryState: 'AWAITING_CHECKS' }),
      });
      vi.mocked(window.api.github.inbox).mockResolvedValue(inbox({ others: [pr({ number: 7, title: 'In line' })] }));
      vi.mocked(window.api.github.pullRequest).mockResolvedValue(queued);

      render(<PullRequestsPanel projectPath={PROJECT} />);
      fireEvent.click(await screen.findByText('In line'));
      fireEvent.click(await screen.findByText('Queued', { selector: 'button' }));
      expect(screen.getByText('Remove from queue')).toBeTruthy();

      act(() => {
        useGithubStore.setState({
          detail: { ...queued, inMergeQueue: false, merge: queueMerge({ stage: 'idle', entryState: null }) },
        });
      });

      expect(await screen.findByText('Merge')).toBeTruthy();
      expect(screen.queryByText('Remove from queue')).toBeNull();
      expect(screen.queryByText('Add to merge queue')).toBeNull();
    });

    test('an admin can skip the queue, choosing a method but not branch deletion', async () => {
      vi.mocked(window.api.github.inbox).mockResolvedValue(inbox({ others: [pr({ number: 7, title: 'Urgent' })] }));
      vi.mocked(window.api.github.pullRequest).mockResolvedValue(
        detail({ number: 7, merge: queueMerge({ stage: 'idle', entryState: null }, { canBypass: true }) }),
      );

      render(<PullRequestsPanel projectPath={PROJECT} />);
      fireEvent.click(await screen.findByText('Urgent'));
      fireEvent.click(await screen.findByText('Merge'));
      expect(screen.getByText('Add to merge queue')).toBeTruthy();

      fireEvent.click(screen.getByText('Merge now, skipping the queue'));
      expect(screen.queryByText('Add to merge queue')).toBeNull();
      expect(screen.queryByText('Delete branch after merge')).toBeNull();
      fireEvent.click(screen.getAllByText('Squash and merge').at(-1)!);

      await waitFor(() => {
        expect(window.api.github.mergePr).toHaveBeenCalledWith(PROJECT, 7, {
          via: 'direct',
          method: 'squash',
          deleteBranch: false,
          bypass: true,
        });
      });
    });
  });

  test('a closed pull request offers no merge', async () => {
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ others: [pr({ number: 6, title: 'Landed already', state: 'merged' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail({ number: 6, state: 'merged' }));

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Landed already'));

    expect(await screen.findByText('Review')).toBeTruthy();
    expect(screen.queryByText('Merge')).toBeNull();
  });

  test('surfaces why the panel is empty instead of rendering blank', async () => {
    vi.mocked(window.api.github.availability).mockResolvedValue({
      available: false,
      reason: 'gh-unauthenticated',
      message: 'The GitHub CLI is not signed in. Run `gh auth login` in a terminal, then refresh.',
    });

    render(<PullRequestsPanel projectPath={PROJECT} />);

    expect(await screen.findByText(/not signed in/)).toBeTruthy();
    expect(window.api.github.inbox).not.toHaveBeenCalled();
  });

  /**
   * The toggle belongs to the pane on the right of the divider, never to the
   * list itself, so that hiding the list cannot take away the control that
   * brings it back.
   */
  test('the list can be hidden and brought back', async () => {
    usePanelStore.getState().setSidebarCollapsed(false);
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );

    render(<PullRequestsPanel projectPath={PROJECT} />);
    expect(await screen.findByText('Please look')).toBeTruthy();

    expect(screen.getByRole('separator')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Hide the list'));
    await waitFor(() => expect(screen.queryByText('Please look')).toBeNull());
    // The seam goes with it: with nothing on its left it divides nothing.
    expect(screen.queryByRole('separator')).toBeNull();

    fireEvent.click(screen.getByLabelText('Show the list'));
    expect(await screen.findByText('Please look')).toBeTruthy();
    expect(screen.getByRole('separator')).toBeTruthy();
  });

  /**
   * The panel frame gives every direct child the same stacking level, so a
   * control floating on the divider between the list and this pane is painted
   * over by the pane, and the press lands on whatever is underneath.
   */
  test('the toggle is reachable with a pull request open', async () => {
    usePanelStore.getState().setSidebarCollapsed(false);
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail());

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));
    await screen.findByText('Summary');

    fireEvent.click(screen.getByLabelText('Hide the list'));
    await waitFor(() => expect(screen.getByLabelText('Show the list')).toBeTruthy());
    // The pull request stays open through it — this hides the list, nothing else.
    expect(screen.getByText('Summary')).toBeTruthy();
  });
  /**
   * Nothing polls GitHub, so a pull request updated while you read it looks
   * exactly like one that has not been — and pressing refresh to find out
   * costs the whole detail fetch and your place in the document. Pointing at
   * the button asks the cheap question instead.
   */
  test('hovering refresh checks for changes and says what it found', async () => {
    usePanelStore.getState().setSidebarCollapsed(false);
    vi.mocked(window.api.github.inbox).mockResolvedValue(
      inbox({ needsReview: [pr({ number: 5, title: 'Please look' })] }),
    );
    vi.mocked(window.api.github.pullRequest).mockResolvedValue(detail({ headSha: 'bbb' }));
    vi.mocked(window.api.github.pullRequestFreshness).mockResolvedValue({
      headSha: 'ccc',
      updatedAt: '2026-07-02T00:00:00.000Z',
      state: 'open',
      isDraft: false,
    });

    render(<PullRequestsPanel projectPath={PROJECT} />);
    fireEvent.click(await screen.findByText('Please look'));
    await screen.findByText('Summary');

    // Nothing is asked until the button is pointed at.
    expect(window.api.github.pullRequestFreshness).not.toHaveBeenCalled();

    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Refresh' }).parentElement as HTMLElement);

    await waitFor(() => expect(window.api.github.pullRequestFreshness).toHaveBeenCalledWith(PROJECT, 5));
    expect(await screen.findByText('New commits — refresh to read them')).toBeTruthy();

    // Pointed at again, asked again: a kept answer is one that looks live and
    // is not. The tooltip's own delay is what keeps a passing mouse quiet.
    fireEvent.mouseLeave(screen.getByRole('button', { name: 'Refresh' }).parentElement as HTMLElement);
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Refresh' }).parentElement as HTMLElement);
    await waitFor(() => expect(window.api.github.pullRequestFreshness).toHaveBeenCalledTimes(2));
  });
});
