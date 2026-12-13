import { useCallback, useEffect, useRef, useState } from 'react';
import type { DiffFoldChange } from '../../types';

/**
 * What is folded in one worktree's diff, kept in main so it survives the panel
 * closing. Re-read whenever `revision` changes, which is when a file edited since
 * it was marked Viewed comes back unread.
 */
export function useDiffFolds(worktreePath: string, revision: string) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  // Through a ref so `change` keeps its identity: it reaches every memoized file section.
  const foldedRef = useRef(folded);
  foldedRef.current = folded;
  // A read sent before a write answers after it, and would undo the change on screen.
  const latest = useRef(0);

  const apply = useCallback(async (request: Promise<string[]>) => {
    const ticket = ++latest.current;
    try {
      const next = await request;
      if (ticket === latest.current) setFolded(new Set(next));
    } catch {
      // The diff is still readable without them.
    }
  }, []);

  useEffect(() => {
    void apply(window.api.diffFolds.list(worktreePath));
  }, [apply, worktreePath, revision]);

  const change = useCallback(
    (changesFrom: (folded: ReadonlySet<string>) => DiffFoldChange[], lens?: string) => {
      const changes = changesFrom(foldedRef.current);
      const next = new Set(foldedRef.current);
      for (const { id, folded } of changes) {
        if (folded) next.add(id);
        else next.delete(id);
      }
      setFolded(next);
      void apply(window.api.diffFolds.set(worktreePath, changes, lens));
    },
    [apply, worktreePath],
  );

  return { folded, change };
}
