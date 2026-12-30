/**
 * Test setup for renderer (React) tests.
 * Provides jsdom environment and mocks window.api.
 */
import * as webStreams from 'node:stream/web';
import { vi, afterEach, beforeEach } from 'vitest';
import { cleanup, configure } from '@testing-library/react';
import type { SessionsEnded } from '../../endedScope';
import { NAMED_AGENT_IDS } from '../../agents/registry';
import { agentHealth } from '../agentHealth';
import { resetFrecencyForTests } from '../../utils/paletteFrecency';
import { useProjectStore } from '../../stores/projectStore';
import { useProjectDataStore } from '../../stores/projectDataStore';
import type { Script } from '../../types';

/**
 * Importing the renderer logger under jsdom hangs — no error, no timeout, it
 * takes the whole run with it, and the only symptom is a test file that never
 * reports. Every renderer test so far has mocked it at the top of the file,
 * which works but means the next one that does not gets an hour of bisecting.
 * Mocked here so a component can be imported without knowing this.
 */
vi.mock('electron-log/renderer', () => ({
  default: { scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

// It looks again as soon as the DOM changes, but only every 50ms for anything else a test waits on.
vi.mock('@testing-library/react', async (importOriginal) => {
  const library = await importOriginal<typeof import('@testing-library/react')>();
  const waitFor: typeof library.waitFor = (callback, options) => library.waitFor(callback, { interval: 5, ...options });
  return { ...library, waitFor };
});

// Compiling a Shiki grammar blocks for 0.2s, and for the default 1s with several test runs at once.
configure({ asyncUtilTimeout: 5_000 });

beforeEach(() => {
  for (const store of [useProjectStore, useProjectDataStore]) store.setState({ ...store.getInitialState() }, true);
});

// Cleanup React DOM after each test
afterEach(() => {
  cleanup();
  resetFrecencyForTests();
});

// jsdom doesn't implement matchMedia; the theme manager queries the OS
// appearance at module load.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }),
});

// Stub the icon registry. The real module statically imports ~200 Phosphor
// SVGs via Vite's `?raw` query, which Vitest's resolver chokes on (each
// import is a separate fetch through the asset transform pipeline). Tests
// don't need real icon glyphs — an empty proxy satisfies any name lookup.
vi.mock('../../utils/icons', () => ({
  iconMap: new Proxy({} as Record<string, string>, {
    get: () => '<svg></svg>',
  }),
}));

const endedListeners = new Set<(ended: SessionsEnded) => void>();
const ended = (what: SessionsEnded) => endedListeners.forEach((listener) => listener(what));
afterEach(() => endedListeners.clear());

const mockApi = {
  getProjects: vi.fn().mockResolvedValue([]),
  openProject: vi.fn().mockResolvedValue({ success: true }),
  openInFinder: vi.fn().mockResolvedValue({ success: true }),
  openFileInEditor: vi.fn().mockResolvedValue({ success: true }),
  openExternal: vi.fn().mockResolvedValue(undefined),
  refreshProjects: vi.fn().mockResolvedValue([]),
  getGitStatus: vi.fn().mockResolvedValue(null),
  getGitFileStatus: vi.fn().mockResolvedValue(null),
  getGitDropdownInfo: vi.fn().mockResolvedValue(null),
  listDiffBases: vi.fn().mockResolvedValue({ refs: [], upstream: null, defaultRemote: null, lastFetch: null }),
  fetchDiffBase: vi.fn().mockResolvedValue({ success: true }),
  gitCheckout: vi.fn().mockResolvedValue({ success: true }),
  gitCreateBranch: vi.fn().mockResolvedValue({ success: true }),
  gitMergeIntoMain: vi.fn().mockResolvedValue({ success: true }),
  getFileDiff: vi.fn().mockResolvedValue(null),
  createProject: vi.fn().mockResolvedValue({ success: true }),
  showFolderPicker: vi.fn().mockResolvedValue({ canceled: true, filePaths: [] }),
  listClones: vi.fn().mockResolvedValue([]),
  onClonesChanged: vi.fn().mockReturnValue(() => {}),
  onCloneLanded: vi.fn().mockReturnValue(() => {}),
  onCliChatSettingsChanged: vi.fn().mockReturnValue(() => {}),
  rendererListening: vi.fn(),
  listGithubRepos: vi.fn().mockResolvedValue({ repos: [] }),
  resolveGithubRepo: vi.fn().mockResolvedValue({ status: 'unknown' }),
  addProject: vi.fn().mockResolvedValue({ success: true }),
  initGitRepo: vi.fn().mockResolvedValue({ success: true }),
  removeProject: vi.fn().mockResolvedValue({ success: true }),
  reorderProjects: vi.fn().mockResolvedValue({ success: true }),
  setProjectIconColor: vi.fn().mockResolvedValue({ success: true }),
  setProjectIcon: vi.fn().mockResolvedValue({ success: true }),
  clearProjectIcon: vi.fn().mockResolvedValue({ success: true }),
  onFullscreenChange: vi.fn().mockReturnValue(() => {}),
  isFullscreen: vi.fn().mockResolvedValue(false),
  onNavigate: vi.fn().mockReturnValue(() => {}),
  onZoom: vi.fn().mockReturnValue(() => {}),
  zoomWindow: vi.fn().mockResolvedValue(undefined),
  whenOuidReady: vi.fn().mockResolvedValue({ processStartAt: 0, appReadyAt: 0, ouidStartAt: null, connectedAt: 0 }),
  getPathForFile: vi.fn().mockReturnValue(''),
  homePath: vi.fn().mockResolvedValue('/Users/test'),
  getDefaultProjectsFolder: vi.fn().mockResolvedValue('/Users/test/Ouijit'),
  hostname: vi.fn().mockResolvedValue('my-mac.local'),
  pty: {
    spawn: vi.fn().mockResolvedValue({ success: true, ptyId: 'pty-test-1' }),
    write: vi.fn(),
    resize: vi.fn(),
    setLabel: vi.fn(),
    onData: vi.fn().mockReturnValue(() => {}),
    onExit: vi.fn().mockReturnValue(() => {}),
    getActiveSessions: vi.fn().mockResolvedValue([]),
    reconnect: vi.fn().mockResolvedValue({ success: true }),
    onRestarted: vi.fn().mockReturnValue(() => {}),
  },
  onOuidReconnected: vi.fn().mockReturnValue(() => {}),
  onUpdateAvailable: vi.fn().mockReturnValue(() => {}),
  onUpdateStatus: vi.fn().mockReturnValue(() => {}),
  checkForUpdates: vi.fn().mockResolvedValue(undefined),
  onOuidFailed: vi.fn().mockReturnValue(() => {}),
  cards: {
    states: vi.fn().mockResolvedValue({}),
    setState: vi.fn(),
  },
  machines: {
    list: vi.fn().mockResolvedValue([]),
    refreshAgents: vi.fn().mockResolvedValue(undefined),
    setEnabled: vi.fn().mockResolvedValue([]),
    add: vi.fn().mockResolvedValue([]),
    install: vi.fn().mockResolvedValue([]),
    trust: vi.fn().mockResolvedValue([]),
    connect: vi.fn().mockResolvedValue([]),
    loginCommand: vi.fn().mockResolvedValue({ command: 'ssh host', cwd: '/home' }),
    setOption: vi.fn().mockResolvedValue([]),
    onChanged: vi.fn().mockReturnValue(() => {}),
    cancelAdd: vi.fn().mockResolvedValue([]),
    remove: vi.fn().mockResolvedValue({ removed: true, uninstalled: true, machines: [] }),
    sshHosts: vi.fn().mockResolvedValue([]),
    cancelUpdate: vi.fn().mockResolvedValue([]),
    retrySandbox: vi.fn().mockResolvedValue([]),
  },
  sessions: {
    summary: vi.fn().mockResolvedValue([]),
    stopAll: vi.fn().mockResolvedValue({ left: 0 }),
    onConfirmStopAll: vi.fn().mockReturnValue(() => {}),
    onFocus: vi.fn().mockReturnValue(() => {}),
    end: vi.fn(async (sessionId: string) => ended({ scope: { sessionId }, kept: [] })),
    endTask: vi.fn(async (projectPath: string, taskNumber: number, kept: string[]) =>
      ended({ scope: { projectPath, taskNumber }, kept }),
    ),
    onEnded: vi.fn((listener: (ended: SessionsEnded) => void) => {
      endedListeners.add(listener);
      return () => endedListeners.delete(listener);
    }),
  },
  power: {
    status: vi.fn().mockResolvedValue({ on: false, here: 0, elsewhere: [] }),
    onChanged: vi.fn().mockReturnValue(() => {}),
  },
  onOpenSettings: vi.fn().mockReturnValue(() => {}),
  chat: {
    probe: vi.fn().mockResolvedValue({ installed: true }),
    start: vi.fn(),
    snapshot: vi.fn().mockResolvedValue(null),
    listLive: vi.fn().mockResolvedValue([]),
    listCards: vi.fn().mockResolvedValue([]),
    since: vi.fn().mockResolvedValue(null),
    emptyForTask: vi.fn().mockResolvedValue(null),
    latestForTask: vi.fn().mockResolvedValue(null),
    cardChats: vi.fn().mockResolvedValue([]),
    prompt: vi.fn(),
    answer: vi.fn().mockResolvedValue(true),
    interrupt: vi.fn().mockResolvedValue(undefined),
    attachmentPreview: vi.fn().mockResolvedValue(null),
    keptImage: vi.fn().mockResolvedValue(null),
    localImage: vi.fn().mockResolvedValue(null),
    attachmentSize: vi.fn().mockResolvedValue(null),
    setModel: vi.fn().mockResolvedValue(undefined),
    setEffort: vi.fn().mockResolvedValue(undefined),
    setMode: vi.fn().mockResolvedValue(undefined),
    rewind: vi.fn().mockResolvedValue(undefined),
    compact: vi.fn().mockResolvedValue(undefined),
    runUnsandboxed: vi.fn().mockResolvedValue(undefined),
    stopBackground: vi.fn().mockResolvedValue(undefined),
    backgroundOutput: vi.fn().mockResolvedValue(null),
    fork: vi.fn(),
    stop: vi.fn().mockResolvedValue(undefined),
    unfollow: vi.fn().mockResolvedValue(undefined),
    trash: vi.fn().mockResolvedValue(undefined),
    restore: vi.fn().mockResolvedValue(undefined),
    discard: vi.fn().mockResolvedValue(undefined),
    onEvent: vi.fn().mockReturnValue(() => {}),
    onWanted: vi.fn().mockReturnValue(() => {}),
  },
  automations: {
    list: vi.fn().mockResolvedValue([]),
    get: vi.fn().mockResolvedValue(null),
    runs: vi.fn().mockResolvedValue([]),
    skipped: vi.fn().mockResolvedValue([]),
    seen: vi.fn().mockResolvedValue(undefined),
    create: vi.fn().mockResolvedValue(null),
    edit: vi.fn().mockResolvedValue(null),
    confirm: vi.fn().mockResolvedValue(null),
    pause: vi.fn().mockResolvedValue(null),
    resume: vi.fn().mockResolvedValue(null),
    run: vi.fn().mockResolvedValue({ status: 'accepted', delivery: 1 }),
    delete: vi.fn().mockResolvedValue(undefined),
    rotateSecret: vi.fn().mockResolvedValue({ secret: 'ouat_test' }),
    setNotes: vi.fn().mockResolvedValue(undefined),
    restoreNotes: vi.fn().mockResolvedValue(undefined),
    hookFailed: vi.fn().mockResolvedValue(undefined),
    onChanged: vi.fn().mockReturnValue(() => {}),
  },
  homeChat: {
    start: vi.fn().mockResolvedValue(null),
    restart: vi.fn().mockResolvedValue(null),
    reconfigure: vi.fn().mockResolvedValue(null),
    wake: vi.fn().mockResolvedValue(undefined),
    create: vi.fn().mockResolvedValue(null),
    switch: vi.fn().mockResolvedValue(null),
    list: vi.fn().mockResolvedValue({ currentId: '', chats: [], pinnedIds: [], following: {} }),
    dir: vi.fn().mockResolvedValue('/Users/test/Library/Application Support/ouijit/chat'),
    rename: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue({ currentId: '', chats: [], pinnedIds: [], following: {} }),
    restore: vi.fn().mockResolvedValue({ currentId: '', chats: [], pinnedIds: [], following: {} }),
    pin: vi.fn().mockResolvedValue({ currentId: '', chats: [], pinnedIds: [], following: {} }),
    unpin: vi.fn().mockResolvedValue({ currentId: '', chats: [], pinnedIds: [], following: {} }),
    setPinned: vi.fn().mockResolvedValue({ currentId: '', chats: [], pinnedIds: [], following: {} }),
    onChanged: vi.fn().mockReturnValue(() => {}),
  },
  trash: {
    list: vi.fn().mockResolvedValue({ tasks: [], chats: [], retentionDays: 30 }),
    purgeTask: vi.fn().mockResolvedValue({ success: true }),
    purgeChat: vi.fn().mockResolvedValue(undefined),
    empty: vi.fn().mockResolvedValue(undefined),
  },
  worktree: {
    validateBranchName: vi.fn().mockResolvedValue({ valid: true }),
    generateBranchName: vi.fn().mockResolvedValue('feat/test'),
    list: vi.fn().mockResolvedValue([]),
    refreshAgents: vi.fn().mockResolvedValue(undefined),
    getDiff: vi.fn().mockResolvedValue(null),
    getFileDiff: vi.fn().mockResolvedValue(null),
    merge: vi.fn().mockResolvedValue({ success: true }),
    ship: vi.fn().mockResolvedValue({ success: true }),
    listBranches: vi.fn().mockResolvedValue([]),
    getMainBranch: vi.fn().mockResolvedValue('main'),
  },
  task: {
    create: vi.fn().mockResolvedValue({ success: true }),
    createAndStart: vi.fn().mockResolvedValue({ success: true }),
    start: vi.fn().mockResolvedValue({ success: true }),
    getAll: vi.fn().mockResolvedValue([]),
    getByNumber: vi.fn().mockResolvedValue(null),
    setStatus: vi.fn().mockResolvedValue({ success: true }),
    delete: vi.fn().mockResolvedValue({ success: true }),
    trash: vi.fn().mockResolvedValue({ success: true, trashed: true }),
    trashRisk: vi.fn().mockResolvedValue({
      unmergedCommits: 0,
      uncommittedFiles: 0,
      descriptionLength: 0,
    }),
    restore: vi.fn().mockResolvedValue({ success: true }),
    setMergeTarget: vi.fn().mockResolvedValue({ success: true }),
    setSurface: vi.fn().mockResolvedValue({ success: true }),
    setSandboxed: vi.fn().mockResolvedValue({ success: true }),
    setName: vi.fn().mockResolvedValue({ success: true }),
    setDescription: vi.fn().mockResolvedValue({ success: true }),
    reorder: vi.fn().mockResolvedValue({ success: true }),
    // A test that spawns into the path this returns should mock it itself.
    checkWorktree: vi.fn().mockResolvedValue({ status: 'present', worktreePath: '/stub/worktree' }),
    recover: vi.fn().mockResolvedValue({ success: true }),
    saveAttachment: vi.fn().mockResolvedValue({ success: false, error: 'not stubbed' }),
  },
  hooks: {
    get: vi.fn().mockResolvedValue({}),
    save: vi.fn().mockResolvedValue({ success: true }),
    delete: vi.fn().mockResolvedValue({ success: true }),
  },
  scripts: {
    getAll: vi.fn().mockResolvedValue([]),
    save: vi.fn((_projectPath: string, script: Script) => Promise.resolve({ success: true, script })),
    delete: vi.fn().mockResolvedValue({ success: true }),
    reorder: vi.fn().mockResolvedValue({ success: true }),
  },
  agentHooks: {
    onStatus: vi.fn().mockReturnValue(() => {}),
    getStatus: vi.fn().mockResolvedValue(null),
  },
  cliPanels: {
    onOp: vi.fn().mockReturnValue(() => {}),
    respond: vi.fn().mockResolvedValue(undefined),
  },
  cliTags: {
    onOp: vi.fn().mockReturnValue(() => {}),
    respond: vi.fn().mockResolvedValue(undefined),
  },
  takeCliTaskCompleted: vi.fn().mockResolvedValue(undefined),
  cliTerminals: {
    onOp: vi.fn().mockReturnValue(() => {}),
    respond: vi.fn().mockResolvedValue(undefined),
  },
  cliAsks: {
    onOp: vi.fn().mockReturnValue(() => {}),
    respond: vi.fn().mockResolvedValue(undefined),
    ended: vi.fn().mockResolvedValue(undefined),
  },
  decisions: {
    list: vi.fn().mockResolvedValue([]),
    refreshAgents: vi.fn().mockResolvedValue(undefined),
    decide: vi.fn().mockResolvedValue(true),
    onChange: vi.fn().mockReturnValue(() => {}),
  },
  plan: {
    read: vi.fn().mockResolvedValue(null),
    readImage: vi.fn().mockResolvedValue(null),
    watch: vi.fn().mockResolvedValue({ success: true }),
    unwatch: vi.fn().mockResolvedValue(undefined),
    onContentChanged: vi.fn().mockReturnValue(() => {}),
    checkFilesExist: vi.fn().mockResolvedValue({}),
    pickFile: vi.fn().mockResolvedValue({ canceled: true, filePath: null }),
    listFiles: vi.fn().mockResolvedValue([]),
  },
  sandbox: {
    status: vi.fn().mockResolvedValue([]),
    nonoProfile: vi.fn().mockResolvedValue({ path: '/home/.config/nono/profiles/ouijit-p.json', own: true }),
    chooseNonoProfile: vi.fn().mockResolvedValue(null),
    resetNonoProfile: vi.fn().mockResolvedValue({ path: '/home/.config/nono/profiles/ouijit-p.json', own: true }),
    openNonoProfile: vi.fn().mockResolvedValue({ success: true }),
    customConfig: vi.fn().mockResolvedValue({}),
    setCustomConfig: vi.fn().mockResolvedValue({ success: true }),
  },
  globalSettings: {
    get: vi.fn().mockResolvedValue(undefined),
    set: vi.fn().mockResolvedValue({ success: true }),
  },
  health: {
    // A machine with every agent on it, so a test that renders the lens
    // settings is not also a test about what is installed.
    check: vi.fn().mockResolvedValue({
      git: true,
      ...agentHealth(...NAMED_AGENT_IDS),
      nono: false,
      gh: true,
      ghVersionOk: true,
    }),
    onUpdate: vi.fn().mockReturnValue(() => {}),
  },
  analysis: {
    refresh: vi.fn().mockResolvedValue(undefined),
    diffSignals: vi.fn().mockResolvedValue(null),
    overview: vi.fn().mockResolvedValue(null),
  },
  diffLens: {
    get: vi.fn().mockResolvedValue(null),
    run: vi.fn().mockResolvedValue({ success: true }),
  },
  lens: {
    list: vi.fn().mockResolvedValue([]),
    refreshAgents: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue({ id: '', name: '', instruction: '' }),
    delete: vi.fn().mockResolvedValue({ success: true }),
    agent: vi.fn().mockResolvedValue(null),
    setAgent: vi.fn().mockResolvedValue({ success: true }),
    onListChanged: vi.fn().mockReturnValue(() => {}),
    onChanged: vi.fn().mockReturnValue(() => {}),
  },
  diffNotes: {
    list: vi.fn().mockResolvedValue([]),
    refreshAgents: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue(undefined),
    discard: vi.fn().mockResolvedValue({ success: true }),
    clear: vi.fn().mockResolvedValue({ success: true }),
  },
  diffFolds: {
    list: vi.fn().mockResolvedValue([]),
    refreshAgents: vi.fn().mockResolvedValue(undefined),
    set: vi.fn().mockResolvedValue([]),
  },
  github: {
    availability: vi.fn().mockResolvedValue({ available: false, reason: 'flag-off' }),
    inbox: vi.fn().mockResolvedValue({
      viewer: '',
      needsReview: [],
      mine: [],
      others: [],
      next: null,
      draftCounts: {},
      linkedTasks: {},
    }),
    searchPullRequests: vi.fn().mockResolvedValue([]),
    pullRequest: vi.fn().mockResolvedValue(null),
    pullRequestFreshness: vi.fn().mockResolvedValue({
      headSha: 'bbb',
      updatedAt: '2026-07-02T00:00:00.000Z',
      state: 'OPEN',
      isDraft: false,
      queueEntryState: null,
    }),
    pullRequestFiles: vi.fn().mockResolvedValue({ files: [], fromGit: false }),
    pullRequestFileDiff: vi.fn().mockResolvedValue(null),
    pullRequestFileVersions: vi.fn().mockResolvedValue({ before: null, after: null }),
    issues: vi.fn().mockResolvedValue({ assigned: [], open: [], assignedNext: null, openNext: null }),
    searchIssues: vi.fn().mockResolvedValue([]),
    issue: vi.fn().mockResolvedValue(null),
    linkTaskIssue: vi.fn().mockResolvedValue({ success: true }),
    detectTaskPr: vi.fn().mockResolvedValue({ prNumber: null }),
    detectProjectPrs: vi.fn().mockResolvedValue({ linked: 0 }),
    drafts: vi.fn().mockResolvedValue([]),
    lens: vi.fn().mockResolvedValue(null),
    runLens: vi.fn().mockResolvedValue({ success: true }),
    viewedFiles: vi.fn().mockResolvedValue([]),
    setFileViewed: vi.fn().mockResolvedValue([]),
    saveDraft: vi.fn().mockResolvedValue({ id: 'draft-1' }),
    discardDraft: vi.fn().mockResolvedValue({ success: true }),
    submitReview: vi.fn().mockResolvedValue({ success: true }),
    comment: vi.fn().mockResolvedValue({ success: true }),
    replyToThread: vi.fn().mockResolvedValue({ success: true }),
    deleteComment: vi.fn().mockResolvedValue({ success: true }),
    resolveThread: vi.fn().mockResolvedValue({ success: true }),
    createPr: vi.fn().mockResolvedValue({ success: true }),
    mergePr: vi.fn().mockResolvedValue({ success: true }),
    closePr: vi.fn().mockResolvedValue({ success: true }),
    leaveMergeQueue: vi.fn().mockResolvedValue({ success: true }),
    taskFromIssue: vi.fn().mockResolvedValue({ success: true }),
    taskFromPr: vi.fn().mockResolvedValue({ success: true }),
    onDraftsChanged: vi.fn().mockReturnValue(() => {}),
  },
  linear: {
    connection: vi.fn().mockResolvedValue({ connected: false, reason: 'no-credential' }),
    setCredential: vi.fn().mockResolvedValue({ success: true }),
    availability: vi.fn().mockResolvedValue({ connected: false, reason: 'flag-off', repoLabels: [], teams: [] }),
    setScope: vi.fn().mockResolvedValue({ success: true }),
    issues: vi.fn().mockResolvedValue(null),
    issuePage: vi.fn().mockResolvedValue({ issues: [], next: null }),
    search: vi.fn().mockResolvedValue([]),
    issue: vi.fn().mockResolvedValue(null),
    comment: vi.fn().mockResolvedValue({ success: true }),
    moveIssue: vi.fn().mockResolvedValue({ success: true }),
    drafts: vi.fn().mockResolvedValue([]),
    discardDraft: vi.fn().mockResolvedValue({ success: true }),
    sendDraft: vi.fn().mockResolvedValue({ success: true }),
    linkTask: vi.fn().mockResolvedValue({ success: true }),
    taskFromIssue: vi.fn().mockResolvedValue({ success: true }),
    onDraftsChanged: vi.fn().mockReturnValue(() => {}),
  },
};

Object.defineProperty(window, 'api', {
  value: mockApi,
  writable: true,
});

// jsdom implements neither of these; Chromium implements both. Stubbed rather
// than guarded at the call site so components can use them unconditionally.
if (!('IntersectionObserver' in window)) {
  class NoopIntersectionObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
    readonly root = null;
    readonly rootMargin = '';
    readonly thresholds: number[] = [];
  }
  Object.defineProperty(window, 'IntersectionObserver', {
    value: NoopIntersectionObserver,
    writable: true,
  });
}

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}

// A Chromium window has these and jsdom's own context does not.
for (const [name, value] of Object.entries(webStreams)) {
  if (!(name in globalThis)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}

// Shiki decompresses its inlined wasm through Blob.stream(), which jsdom's Blob lacks.
if (!Blob.prototype.stream) {
  Blob.prototype.stream = function stream(this: Blob) {
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      start: async (controller) => {
        controller.enqueue(new Uint8Array(await this.arrayBuffer()));
        controller.close();
      },
    });
  };
}
