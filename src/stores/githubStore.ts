import { create } from 'zustand';
import log from 'electron-log/renderer';
import type {
  GithubAvailability,
  PullRequestDetail,
  PullRequestFile,
  GithubIssueList,
  GithubIssueListGroup,
  IssueDetail,
  ReviewDraft,
  InboxResult,
} from '../github/types';

import type { FileDiff } from '../types';
import { usePanelStore } from './panelStore';
import { isFrozenForCapture } from '../capture/frozen';
import { onResync } from '../services/serverResync';
import { describeError } from '../utils/describeError';
import { toggleIn, toggleInList } from '../utils/toggleIn';
import { markSection } from '../github/viewedSections';
import type { DiffAnchor } from '../diffAnchor';

const githubLog = log.scope('github');

/**
 * GitHub's half of the panel: what was fetched, and nothing about what the
 * panel is showing. Which item is open, and which list the tab bar is on, live
 * in `panelStore` — one slot shared with every other source.
 */
interface GithubStoreState {
  projectPath: string | null;
  availability: GithubAvailability | null;

  /** Width of the changed-file rail inside the code pane. */
  railWidth: number;

  inbox: InboxResult | null;
  inboxLoading: boolean;
  inboxError: string | null;

  issues: GithubIssueList | null;
  issuesLoading: boolean;
  issuesError: string | null;

  /** The lists whose next page is on its way. */
  paging: Array<'pulls' | GithubIssueListGroup>;

  issue: IssueDetail | null;
  issueLoading: boolean;
  issueError: string | null;

  detail: PullRequestDetail | null;
  detailLoading: boolean;
  detailError: string | null;

  files: PullRequestFile[];
  /** Parsed diffs per path. The rail binds a lens to these, as the document does. */
  diffs: Map<string, FileDiff | null>;
  filesLoading: boolean;
  filesError: string | null;
  /** True when the file list came from git because the API list failed. */
  filesFromGit: boolean;

  /**
   * Files the reviewer has finished with, at the head on screen. Here rather
   * than in the document so the rail and the pane read one answer, and so it
   * survives switching panes.
   */
  viewedPaths: string[];

  /**
   * Parts of a file the reviewer has finished with. The file is claimed whole once
   * every piece of it has been, at which point the claim moves to `viewedPaths`
   * and is written down.
   *
   * Not kept on disk, unlike that claim: these name the parts of one lens, and the
   * next lens over this change cuts it somewhere else.
   */
  viewedSections: Set<string>;

  /**
   * Parts of the lens folded away, by id. Survives leaving the pane; not kept on
   * disk, since a fold is where you are in a document rather than a verdict on it.
   */
  collapsedGroups: Set<string>;

  /**
   * The section the reader is on, for the rail to mark. Here rather than in the
   * detail view: it changes on every scroll frame, and view state would re-render
   * the whole diff each time.
   */
  activeSection: string | null;

  drafts: ReviewDraft[];
  /** Anchor the user is currently composing a new comment on. */
  composingAt: DiffAnchor | null;
  submitting: boolean;
}

interface GithubStoreActions {
  setProject: (projectPath: string | null) => void;

  loadAvailability: (projectPath: string, recheck?: boolean) => Promise<void>;
  loadInbox: (projectPath: string) => Promise<void>;
  loadIssues: (projectPath: string) => Promise<void>;
  /** Append the next page of open pull requests. Throws when the fetch fails. */
  loadMorePulls: (projectPath: string) => Promise<void>;
  /** Append the next page of one issue group. Throws when the fetch fails. */
  loadMoreIssues: (projectPath: string, group: GithubIssueListGroup) => Promise<void>;

  openPullRequest: (projectPath: string, number: number) => Promise<void>;
  openIssue: (projectPath: string, number: number) => Promise<void>;
  closeDetail: () => void;
  reloadDetail: (projectPath: string) => Promise<void>;
  reloadIssue: (projectPath: string) => Promise<void>;
  reloadOpen: (projectPath: string) => Promise<void>;

  loadDrafts: (projectPath: string, prNumber: number) => Promise<void>;
  setDiffs: (diffs: Map<string, FileDiff | null>) => void;
  setGroupCollapsed: (id: string, collapsed: boolean) => void;
  setActiveSection: (section: string | null) => void;
  loadViewed: (projectPath: string, prNumber: number, headSha: string) => Promise<void>;
  setFileViewed: (projectPath: string, prNumber: number, headSha: string, path: string, viewed: boolean) => void;
  /** `siblings` is every part of that file on screen, so a part read can roll the file up. */
  markSectionViewed: (path: string, section: string, siblings: readonly string[], next: boolean) => void;
  setComposingAt: (anchor: GithubStoreState['composingAt']) => void;
  setSubmitting: (submitting: boolean) => void;
  setRailWidth: (width: number) => void;

  reset: () => void;
}

type GithubStore = GithubStoreState & GithubStoreActions;

export const RAIL_DEFAULT_WIDTH = 228;
export const RAIL_MIN_WIDTH = 160;
export const RAIL_MAX_WIDTH = 480;

/**
 * One project's GitHub session: what a project switch clears. The rail width
 * is excluded by type, since `set({ ...INITIAL })` merges and anything left out
 * survives the reset.
 */
const INITIAL: Omit<GithubStoreState, 'railWidth'> = {
  projectPath: null,
  availability: null,
  inbox: null,
  inboxLoading: false,
  inboxError: null,
  issues: null,
  issuesLoading: false,
  issuesError: null,
  paging: [],
  issue: null,
  issueLoading: false,
  issueError: null,
  detail: null,
  detailLoading: false,
  detailError: null,
  files: [],
  diffs: new Map(),
  filesLoading: false,
  filesError: null,
  filesFromGit: false,
  viewedPaths: [],
  viewedSections: new Set(),
  collapsedGroups: new Set(),
  activeSection: null,
  drafts: [],
  composingAt: null,
  submitting: false,
};

/**
 * Where the reader is in one pull request at one head. Cleared when either
 * changes: these name specific hunks, which a new head invalidates.
 */
const CLEAR_FOR_HEAD: Pick<GithubStoreState, 'viewedPaths' | 'viewedSections' | 'collapsedGroups' | 'activeSection'> = {
  viewedPaths: [],
  viewedSections: new Set(),
  collapsedGroups: new Set(),
  activeSection: null,
};

/**
 * What opening or closing something clears. Both loading flags are cleared
 * with it: the load that just lost its version check returns without clearing
 * its own, and left set the pane opens on a spinner nothing will replace.
 */
const CLEAR_ON_OPEN: Pick<
  GithubStoreState,
  | 'issue'
  | 'issueLoading'
  | 'issueError'
  | 'detail'
  | 'detailLoading'
  | 'detailError'
  | 'files'
  | 'diffs'
  | 'filesLoading'
  | 'filesError'
  | 'filesFromGit'
  | 'drafts'
  | 'composingAt'
> &
  typeof CLEAR_FOR_HEAD = {
  issue: null,
  issueLoading: false,
  issueError: null,
  detail: null,
  detailLoading: false,
  detailError: null,
  files: [],
  diffs: new Map(),
  filesLoading: false,
  filesError: null,
  filesFromGit: false,
  drafts: [],
  composingAt: null,
  ...CLEAR_FOR_HEAD,
};

/**
 * Version counters, same pattern the project store uses: a later load bumps the
 * counter so an earlier in-flight response can't land after it and overwrite
 * fresher data. `gh` forks a process per call, so a switch mid-flight is
 * routine.
 */
let inboxVersion = 0;
let detailVersion = 0;
let issuesVersion = 0;
let issueVersion = 0;

/** The pull request in the panel's slot, if that is what is open. */
function openPrNumber(): number | null {
  const open = usePanelStore.getState().open;
  return open?.source === 'github-pr' ? open.number : null;
}

function openIssueNumber(): number | null {
  const open = usePanelStore.getState().open;
  return open?.source === 'github-issue' ? open.number : null;
}

export const useGithubStore = create<GithubStore>()((set, get) => ({
  ...INITIAL,
  railWidth: RAIL_DEFAULT_WIDTH,

  setProject: (projectPath) => {
    if (get().projectPath === projectPath) return;
    // Bump every counter: a detail or issue fetch already in flight for the
    // previous project would otherwise resolve into this one's store, showing
    // its pull request while every action went to the new project.
    inboxVersion++;
    issuesVersion++;
    detailVersion++;
    issueVersion++;
    set({ ...INITIAL, projectPath });
  },

  loadAvailability: async (projectPath, recheck) => {
    if (isFrozenForCapture()) return;
    try {
      const availability = await window.api.github.availability(projectPath, recheck);
      if (get().projectPath !== projectPath) return;
      set({ availability });
    } catch (error) {
      githubLog.error('availability check failed', { error: describeError(error) });
      if (get().projectPath !== projectPath) return;
      set({ availability: { available: false, message: describeError(error) } });
    }
  },

  loadInbox: async (projectPath) => {
    if (isFrozenForCapture()) return;
    if (!get().availability?.available) {
      inboxVersion++;
      set({ inbox: null, inboxLoading: false, inboxError: null });
      return;
    }
    const version = ++inboxVersion;
    set({ inboxLoading: true, inboxError: null });
    try {
      const inbox = await window.api.github.inbox(projectPath);
      if (version !== inboxVersion || get().projectPath !== projectPath) return;
      set({ inbox, inboxLoading: false });
    } catch (error) {
      if (version !== inboxVersion || get().projectPath !== projectPath) return;
      set({ inboxLoading: false, inboxError: describeError(error) });
    }
  },

  loadIssues: async (projectPath) => {
    if (isFrozenForCapture()) return;
    if (!get().availability?.available) {
      issuesVersion++;
      set({ issues: null, issuesLoading: false, issuesError: null });
      return;
    }
    const version = ++issuesVersion;
    set({ issuesLoading: true, issuesError: null });
    try {
      const issues = await window.api.github.issues(projectPath);
      if (version !== issuesVersion || get().projectPath !== projectPath) return;
      set({ issues, issuesLoading: false });
    } catch (error) {
      if (version !== issuesVersion || get().projectPath !== projectPath) return;
      set({ issuesLoading: false, issuesError: describeError(error) });
    }
  },

  // Each page is checked against the version it was asked under, so a refresh
  // landing first is not appended to: the page belongs to the list it replaced.
  loadMorePulls: async (projectPath) => {
    const after = get().inbox?.next;
    if (!after || get().paging.includes('pulls')) return;
    const version = inboxVersion;
    set({ paging: [...get().paging, 'pulls'] });
    try {
      const page = await window.api.github.inbox(projectPath, after);
      const current = get().inbox;
      if (version !== inboxVersion || get().projectPath !== projectPath || !current) return;
      const shown = new Set([...current.needsReview, ...current.mine, ...current.others].map((pr) => pr.number));
      const fresh = <T extends { number: number }>(rows: T[]) => rows.filter((row) => !shown.has(row.number));
      set({
        inbox: {
          ...current,
          needsReview: [...current.needsReview, ...fresh(page.needsReview)],
          mine: [...current.mine, ...fresh(page.mine)],
          others: [...current.others, ...fresh(page.others)],
          next: page.next,
          draftCounts: { ...current.draftCounts, ...page.draftCounts },
          linkedTasks: { ...current.linkedTasks, ...page.linkedTasks },
        },
      });
    } finally {
      set({ paging: get().paging.filter((p) => p !== 'pulls') });
    }
  },

  loadMoreIssues: async (projectPath, group) => {
    const after = get().issues?.[group === 'open' ? 'openNext' : 'assignedNext'];
    if (!after || get().paging.includes(group)) return;
    const version = issuesVersion;
    set({ paging: [...get().paging, group] });
    try {
      const page = await window.api.github.issues(projectPath, { group, after });
      const current = get().issues;
      if (version !== issuesVersion || get().projectPath !== projectPath || !current) return;
      const shown = new Set([...current.assigned, ...current.open].map((issue) => issue.number));
      const fresh = page[group].filter((issue) => !shown.has(issue.number));
      set({
        issues:
          group === 'open'
            ? { ...current, open: [...current.open, ...fresh], openNext: page.openNext }
            : { ...current, assigned: [...current.assigned, ...fresh], assignedNext: page.assignedNext },
      });
    } finally {
      set({ paging: get().paging.filter((p) => p !== group) });
    }
  },

  /**
   * Open a different pull request: clear what is on screen, then load.
   *
   * Clearing first is the difference between this and `reloadDetail`, which
   * refreshes the same pull request in place.
   */
  openPullRequest: async (projectPath, number) => {
    issueVersion++;
    usePanelStore.getState().setOpen({ source: 'github-pr', number });
    set({ ...CLEAR_ON_OPEN, detailLoading: true });
    await get().reloadDetail(projectPath);
  },

  /**
   * Open one issue, in the same pane and the same chrome as a pull request.
   */
  openIssue: async (projectPath, number) => {
    detailVersion++;
    usePanelStore.getState().setOpen({ source: 'github-issue', number });
    set({ ...CLEAR_ON_OPEN, issueLoading: true });
    await get().reloadIssue(projectPath);
  },

  closeDetail: () => {
    // Bump so a detail load still in flight can't reopen the pane behind the
    // user after they've gone back to the list.
    detailVersion++;
    issueVersion++;
    usePanelStore.getState().close();
    set({ ...CLEAR_ON_OPEN });
  },

  /**
   * Fetch the open pull request again, in place.
   *
   * Nothing visible is cleared: submitting a review, posting a comment and
   * every poll tick land here, and the new data replaces the old when it
   * arrives.
   */
  reloadDetail: async (projectPath) => {
    const number = openPrNumber();
    if (number == null) return;
    const version = ++detailVersion;
    set({ detailLoading: true, detailError: null });

    try {
      const detail = await window.api.github.pullRequest(projectPath, number);
      if (version !== detailVersion || get().projectPath !== projectPath) return;
      const newHead = get().detail?.headSha !== detail.headSha;
      set({ detail, detailLoading: false, ...(newHead ? CLEAR_FOR_HEAD : {}) });

      void get().loadDrafts(projectPath, number);
      void get().loadViewed(projectPath, number, detail.headSha);

      // Files come second: the document renders the description first, and the
      // file list needs the base/head SHAs the detail call just returned.
      set({ filesLoading: true });
      const result = await window.api.github.pullRequestFiles(projectPath, number, detail.baseSha, detail.headSha);
      if (version !== detailVersion || get().projectPath !== projectPath) return;
      set({
        files: result.files,
        filesLoading: false,
        filesFromGit: result.fromGit,
        filesError: result.error ?? null,
      });
    } catch (error) {
      if (version !== detailVersion) return;
      set({
        detailLoading: false,
        filesLoading: false,
        ...(get().detail ? {} : { detailError: describeError(error) }),
      });
      // A refresh that fails leaves what is on screen alone — a poll tick
      // during a dropped connection should not replace a pull request you are
      // reading with an error. Only a first load has nothing to fall back to.
      if (get().detail) githubLog.warn('pull request refresh failed', { number, error: describeError(error) });
    }
  },

  reloadIssue: async (projectPath) => {
    const number = openIssueNumber();
    if (number == null) return;
    const version = ++issueVersion;
    set({ issueLoading: true, issueError: null });

    try {
      const issue = await window.api.github.issue(projectPath, number);
      if (version !== issueVersion || get().projectPath !== projectPath) return;
      set({ issue, issueLoading: false });
    } catch (error) {
      if (version !== issueVersion) return;
      set({ issueLoading: false, ...(get().issue ? {} : { issueError: describeError(error) }) });
      if (get().issue) githubLog.warn('issue refresh failed', { number, error: describeError(error) });
    }
  },

  /**
   * Refresh whatever is open. For anything that can act on both — deleting a
   * comment reaches the same endpoint from either view — so the caller doesn't
   * have to know which of the two it is looking at.
   */
  reloadOpen: async (projectPath) => {
    const store = get();
    await (openIssueNumber() != null ? store.reloadIssue(projectPath) : store.reloadDetail(projectPath));
  },

  loadDrafts: async (projectPath, prNumber) => {
    try {
      // The head is what a draft written against an older one is followed into.
      // Absent while the detail is still arriving, and the drafts then come back
      // anchored where they were until the next load.
      const detail = get().detail;
      const head = detail?.number === prNumber ? { baseSha: detail.baseSha, headSha: detail.headSha } : undefined;
      const drafts = await window.api.github.drafts(projectPath, prNumber, head);
      if (openPrNumber() !== prNumber) return;
      set({ drafts });
    } catch (error) {
      githubLog.warn('failed to load review drafts', { error: describeError(error) });
    }
  },

  setComposingAt: (composingAt) => set({ composingAt }),
  setSubmitting: (submitting) => set({ submitting }),

  setDiffs: (diffs) => set({ diffs }),

  setActiveSection: (section) => {
    if (get().activeSection !== section) set({ activeSection: section });
  },

  setGroupCollapsed: (id, collapsed) => {
    set({ collapsedGroups: toggleIn(get().collapsedGroups, id, collapsed) });
  },

  markSectionViewed: (path, section, siblings, next) => {
    const { projectPath, detail, viewedPaths, viewedSections, setFileViewed } = get();
    const change = markSection(viewedSections, viewedPaths.includes(path), siblings, section, next);
    set({ viewedSections: change.sections });
    const number = openPrNumber();
    if (change.file === undefined || !projectPath || number === null || !detail) return;
    setFileViewed(projectPath, number, detail.headSha, path, change.file);
  },

  loadViewed: async (projectPath, prNumber, headSha) => {
    const paths = await window.api.github.viewedFiles(projectPath, prNumber, headSha);
    // The pane may have moved on while this was in flight; landing then would
    // mark files done on whatever is open now.
    if (get().projectPath !== projectPath || openPrNumber() !== prNumber) return;
    set({ viewedPaths: paths });
  },

  setFileViewed: (projectPath, prNumber, headSha, path, viewed) => {
    // Applied here and written behind, so the checkbox does not wait on a
    // round trip. The write reverts it on failure.
    const current = get().viewedPaths;
    set({ viewedPaths: toggleInList(current, path, viewed) });
    void window.api.github.setFileViewed(projectPath, prNumber, headSha, path, viewed).catch(() => {
      set({ viewedPaths: current });
    });
  },

  setRailWidth: (width) => set({ railWidth: Math.max(RAIL_MIN_WIDTH, Math.min(RAIL_MAX_WIDTH, Math.round(width))) }),

  reset: () => set({ ...INITIAL }),
}));

onResync(async () => {
  const { projectPath } = useGithubStore.getState();
  if (!projectPath) return;
  await useGithubStore.getState().loadAvailability(projectPath);
  await Promise.all([
    useGithubStore.getState().loadInbox(projectPath),
    useGithubStore.getState().loadIssues(projectPath),
  ]);
});
