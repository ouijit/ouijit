import { useCallback, useEffect } from 'react';
import { writingOfPart } from '../../lens/lens';
import { toggleIn } from '../../utils/toggleIn';
import { useStoredSet } from './useStoredSet';

/** Parts and folders folded in one worktree's diff, kept so they survive the panel closing. */
export function useDiffFolds(worktreePath: string, revision: string) {
  const { members: folded, setMembers, apply } = useStoredSet();

  useEffect(() => {
    void apply(window.api.diffFolds.list(worktreePath));
  }, [apply, worktreePath, revision]);

  /** `inLens` for a part, or a folder in one: its id begins with the part's. */
  const fold = useCallback(
    (id: string, next: boolean, inLens: boolean) => {
      setMembers((prev) => toggleIn(prev, id, next));
      void apply(window.api.diffFolds.set(worktreePath, id, next, inLens ? writingOfPart(id) : undefined));
    },
    [apply, setMembers, worktreePath],
  );

  return { folded, fold };
}
