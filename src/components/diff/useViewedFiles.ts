import { useCallback, useEffect, useRef } from 'react';
import { isSectionViewed, markSection } from '../../github/viewedSections';
import { toggleIn } from '../../utils/toggleIn';
import { useStoredSet } from './useStoredSet';

/**
 * Files marked read in one worktree's diff, and parts of one under a lens, kept
 * so the marks survive the panel closing. Re-read whenever `revision` changes,
 * which is when a file edited since its mark comes back unread.
 *
 * Whole files are held by path and parts by section key in the one set.
 */
export function useViewedFiles(worktreePath: string, revision: string) {
  const { members: marks, setMembers, apply } = useStoredSet();
  // Through a ref so `mark` keeps its identity: it reaches every memoized file section.
  const marksRef = useRef(marks);
  marksRef.current = marks;

  useEffect(() => {
    void apply(window.api.diffViewed.list(worktreePath));
  }, [apply, worktreePath, revision]);

  const isViewed = useCallback(
    (section: string, path: string) => isSectionViewed(marks, marks, section, path),
    [marks],
  );

  const mark = useCallback(
    (section: string, path: string, siblings: readonly string[], next: boolean) => {
      const current = marksRef.current;
      const change = markSection(current, current.has(path), siblings, section, next);
      const whole = change.file ?? current.has(path);
      const marked = toggleIn(change.sections, path, whole);
      setMembers(marked);
      const parts = siblings.filter((sibling) => sibling !== path && marked.has(sibling));
      void apply(window.api.diffViewed.set(worktreePath, path, whole, parts));
    },
    [apply, setMembers, worktreePath],
  );

  return { isViewed, mark };
}
