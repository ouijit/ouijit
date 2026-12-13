import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { DiffPanel } from '../../components/diff/DiffPanel';
import { useUIStore, DIFF_FILE_LIST_DEFAULT_WIDTH } from '../../stores/uiStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { DEFAULT_DISPLAY_STATE } from '../../stores/terminalDisplay';
import { _resetLensRunsForTesting } from '../../components/diff/useLensSession';
import { _resetCacheForTesting, saveDiffLens } from '../../db';
import { foldsInDiff, setDiffFolded, setFileViewed, viewedFiles } from '../../diffFoldService';
import { worktreeSubjectKey } from '../../lens/subjectKeys';
import { parseLens } from '../../lens/lens';
import { NARRATIVE, lensOnFile } from '../lensFixtures';

// terminalReact pulls xterm in, which hangs under jsdom.
vi.mock('../../components/terminal/terminalReact', () => ({
  refreshTerminalGitStatus: vi.fn().mockResolvedValue(undefined),
}));

const FILES = [
  { path: 'src/db/repo.ts', status: 'M' as const, additions: 6, deletions: 1 },
  { path: 'src/db/schema.ts', status: 'M' as const, additions: 2, deletions: 0 },
  { path: 'src/ui/Panel.tsx', status: 'M' as const, additions: 3, deletions: 3 },
];

const LENS_BODY = JSON.stringify({
  groups: [{ title: 'Where it is stored', slices: [{ path: 'src/db/schema.ts' }, { path: 'src/db/repo.ts' }] }],
});

let tree: string;

function showFiles(files: typeof FILES): void {
  useTerminalStore.setState({
    displayStates: {
      'pty-1': {
        ...DEFAULT_DISPLAY_STATE,
        ptyId: 'pty-1',
        projectPath: tree,
        gitFileStatus: {
          branch: 'feat/x',
          base: 'main',
          mainBranch: 'main',
          commitsAheadOfMain: 1,
          changedFiles: files,
          untrackedFiles: [],
        },
      },
    },
  });
}

function openPanel() {
  return render(<DiffPanel ptyId="pty-1" projectPath={tree} fullWidth onToggleFullWidth={vi.fn()} onClose={vi.fn()} />);
}

/** A panel closed by hand reopens long after main has answered; this one reopens at once. */
async function settled(...calls: ((...args: never[]) => Promise<unknown>)[]): Promise<void> {
  await Promise.all(calls.flatMap((call) => vi.mocked(call).mock.results.map((result) => result.value)));
}

const part = () => screen.getAllByRole('button', { name: /Where it is stored/ })[0];
const viewedButton = () =>
  document.querySelector<HTMLButtonElement>('.diff-card[data-path="src/ui/Panel.tsx"] button[aria-label="Viewed"]');
const folder = () => screen.getByText('src/ui').closest<HTMLElement>('[data-expanded]')!;

/**
 * The panel against the real store of folds, under a real worktree, so what
 * survives the panel closing is what main keeps rather than what a fake does.
 */
describe("what is folded in a worktree's diff", () => {
  beforeEach(async () => {
    cleanup();
    vi.clearAllMocks();
    _resetCacheForTesting();
    _resetLensRunsForTesting();
    tree = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-diff-panel-folds-'));
    for (const file of FILES) {
      await fs.mkdir(path.dirname(path.join(tree, file.path)), { recursive: true });
      await fs.writeFile(path.join(tree, file.path), `${file.path}\n`);
    }
    useUIStore.setState({ diffFileListCollapsed: false, diffFileListWidth: DIFF_FILE_LIST_DEFAULT_WIDTH });
    showFiles(FILES);

    await saveDiffLens(tree, worktreeSubjectKey(tree, 'main'), 'pin', LENS_BODY, null);
    vi.mocked(window.api.diffLens.get).mockResolvedValue(lensOnFile(parseLens(LENS_BODY)));
    vi.mocked(window.api.lens.list).mockResolvedValue([NARRATIVE]);
    vi.mocked(window.api.getFileDiff).mockResolvedValue(null);
    vi.mocked(window.api.worktree.getFileDiff).mockResolvedValue(null);
    vi.mocked(window.api.diffViewed.list).mockImplementation(viewedFiles);
    vi.mocked(window.api.diffViewed.set).mockImplementation(setFileViewed);
    vi.mocked(window.api.diffFolds.list).mockImplementation(foldsInDiff);
    vi.mocked(window.api.diffFolds.set).mockImplementation(setDiffFolded);
  });

  test('a viewed file, a folded part and a folded folder survive the panel closing; an edit reopens only the file', async () => {
    const { unmount } = openPanel();
    await screen.findAllByText('Where it is stored');

    fireEvent.click(viewedButton()!);
    fireEvent.click(part());
    fireEvent.click(within(folder()).getByText('src/ui'));
    await settled(window.api.diffViewed.set, window.api.diffFolds.set);

    unmount();
    openPanel();
    await waitFor(() => {
      expect(viewedButton()?.getAttribute('aria-pressed')).toBe('true');
      expect(part().getAttribute('aria-expanded')).toBe('false');
      expect(folder().getAttribute('data-expanded')).toBe('false');
    });

    await fs.writeFile(path.join(tree, 'src/ui/Panel.tsx'), 'edited\n');
    await act(async () => showFiles([...FILES.slice(0, 2), { ...FILES[2], additions: 4 }]));
    await waitFor(() => expect(viewedButton()?.getAttribute('aria-pressed')).toBe('false'));
    expect(part().getAttribute('aria-expanded')).toBe('false');
    expect(folder().getAttribute('data-expanded')).toBe('false');
  });
});
