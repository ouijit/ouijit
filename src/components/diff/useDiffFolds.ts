import { useCallback, useEffect, useRef, useState } from 'react';
import type { DiffFoldChange } from '../../types';
import { toggleIn } from '../../utils/toggleIn';

/**
 * What is folded in one worktree's diff, kept in main so it survives the panel
 * closing. Re-read with the diff it folds, so a file edited since it was marked
 * Viewed comes back unread as its new diff loads.
 */
export function useDiffFolds(worktreePath: string, revision: string) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  // Through a ref so `change` keeps its identity: it reaches every memoized file section.
  const foldedRef = useRef(folded);
  foldedRef.current = folded;
  // A read still in flight when a change lands would put back the set from before it.
  const latest = useRef(0);

  const apply = useCallback(async (request: Promise<string[]>) => {
    const ticket = ++latest.current;
    try {
      const next = await request;
      if (ticket !== latest.current) return;
      foldedRef.current = new Set(next);
      setFolded(foldedRef.current);
    } catch {
      // The diff is still readable without them.
    }
  }, []);

  useEffect(() => {
    foldedRef.current = new Set();
    setFolded(foldedRef.current);
  }, [worktreePath]);

  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void apply(window.api.diffFolds.list(worktreePath)).then(() => {
      if (current) setLoadedFor(worktreePath);
    });
    return () => {
      current = false;
    };
  }, [apply, worktreePath, revision]);

  const change = useCallback(
    (changesFrom: (folded: ReadonlySet<string>) => DiffFoldChange[]) => {
      const changes = changesFrom(foldedRef.current);
      if (changes.length === 0) return;
      foldedRef.current = changes.reduce((set, { id, folded }) => toggleIn(set, id, folded), foldedRef.current);
      setFolded(foldedRef.current);
      void apply(window.api.diffFolds.set(worktreePath, changes).catch(() => window.api.diffFolds.list(worktreePath)));
    },
    [apply, worktreePath],
  );

  return { folded, change, loaded: loadedFor === worktreePath };
}
