import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useTerminalStore, type TerminalDisplayState } from './terminalStore';

type Fields<K extends keyof TerminalDisplayState> = Record<string, Pick<TerminalDisplayState, K>>;

/** The display state of `ptyIds`, cut down to `fields`, which has to be a constant. */
export function useDisplayFields<K extends keyof TerminalDisplayState>(
  ptyIds: readonly string[],
  fields: readonly K[],
): Fields<K> {
  const flat = useTerminalStore(
    useShallow((s) =>
      ptyIds.flatMap((id) => {
        const display = s.displayStates[id];
        return display ? [id, ...fields.map((field) => display[field])] : [];
      }),
    ),
  );
  return useMemo(() => {
    const out: Fields<K> = {};
    const width = fields.length + 1;
    for (let i = 0; i < flat.length; i += width) {
      const entry = {} as Pick<TerminalDisplayState, K>;
      fields.forEach((field, j) => {
        entry[field] = flat[i + 1 + j] as TerminalDisplayState[K];
      });
      out[flat[i] as string] = entry;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `fields` is a constant
  }, [flat]);
}

/** `ids` itself until its members change, so a list derived fresh each render can feed memos and memoized rows. */
export function useStableIds(ids: string[]): string[] {
  const key = ids.join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the members, not the array
  return useMemo(() => ids, [key]);
}
