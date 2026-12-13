import type { BrowserWindow } from 'electron';
import { typedHandle, typedPush } from '../helpers';
import { liveNotes, saveNote, discardNote, clearNotes } from '../../diffNotesService';
import { foldsInDiff, setDiffFolds } from '../../diffFoldService';
import { readDiffLens, writeDiffLens } from '../../lens/worktreeSubject';
import { listLenses, saveLens, deleteLens, getLensAgentChoice, setLensAgentChoice } from '../../lens/config';

export function registerDiffPanelHandlers(mainWindow: BrowserWindow): void {
  typedHandle('diff-notes:list', (worktreePath, keep) => liveNotes(worktreePath, keep));
  typedHandle('diff-notes:save', (input) => saveNote(input));
  typedHandle('diff-notes:discard', (id) => discardNote(id));
  typedHandle('diff-notes:clear', (worktreePath) => clearNotes(worktreePath));
  typedHandle('diff-folds:list', (worktreePath) => foldsInDiff(worktreePath));
  typedHandle('diff-folds:set', (worktreePath, changes, lens) => setDiffFolds(worktreePath, changes, lens));

  typedHandle('diff-lens:get', (target) => readDiffLens(target));
  typedHandle('diff-lens:run', (target, lensId) => writeDiffLens(target, lensId));

  // Not among the GitHub handlers: those all require a repo identity, and a
  // worktree diff reads these lenses without one.
  typedHandle('lens:list', (projectPath) => listLenses(projectPath));
  typedHandle('lens:save', async (projectPath, input) => {
    const lens = await saveLens(projectPath, input);
    typedPush(mainWindow, 'lens:list-changed', projectPath);
    return lens;
  });
  typedHandle('lens:delete', async (projectPath, lensId) => {
    const result = await deleteLens(projectPath, lensId);
    typedPush(mainWindow, 'lens:list-changed', projectPath);
    return result;
  });
  typedHandle('lens:agent', (projectPath) => getLensAgentChoice(projectPath));
  typedHandle('lens:set-agent', (projectPath, chosenId) => setLensAgentChoice(projectPath, chosenId));
}
