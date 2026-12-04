import { useCallback, useEffect, useRef, useState } from 'react';
import { isSectionViewed, markSection } from '../../github/viewedSections';
import { toggleIn } from '../../utils/toggleIn';

/**
 * Files marked read in one worktree's diff, kept in the database so the marks
 * survive the panel closing. Re-read whenever `revision` changes, which is when
 * a file edited since its mark comes back unread.
 *
 * Parts of a file under a lens are held here alone, as in a pull request review:
 * only the claim about the whole file is written down.
 */
export function useViewedFiles(worktreePath: string, revision: string) {
  const [paths, setPaths] = useState<ReadonlySet<string>>(new Set());
  const [sections, setSections] = useState<ReadonlySet<string>>(new Set());
  // Through refs so `mark` keeps its identity: it reaches every memoized file section.
  const pathsRef = useRef(paths);
  pathsRef.current = paths;
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;
  // A read sent before a write answers after it, and would undo the mark on screen.
  const latest = useRef(0);

  const apply = useCallback(async (request: Promise<string[]>) => {
    const ticket = ++latest.current;
    try {
      const next = await request;
      if (ticket === latest.current) setPaths(new Set(next));
    } catch {
      // The diff is still readable without them.
    }
  }, []);

  useEffect(() => setSections(new Set()), [worktreePath]);

  useEffect(() => {
    void apply(window.api.diffViewed.list(worktreePath));
  }, [apply, worktreePath, revision]);

  const isViewed = useCallback(
    (section: string, path: string) => isSectionViewed(paths, sections, section, path),
    [paths, sections],
  );

  const mark = useCallback(
    (section: string, path: string, siblings: readonly string[], next: boolean) => {
      const change = markSection(sectionsRef.current, pathsRef.current.has(path), siblings, section, next);
      setSections(change.sections);
      if (change.file === undefined) return;
      setPaths(toggleIn(pathsRef.current, path, change.file));
      void apply(window.api.diffViewed.set(worktreePath, path, change.file));
    },
    [apply, worktreePath],
  );

  return { isViewed, mark };
}
