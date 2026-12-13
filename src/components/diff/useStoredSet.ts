import { useCallback, useRef, useState } from 'react';

/**
 * A set of ids the main process holds, with each reply to a read or a write
 * answering for the whole set. Replies are applied in the order sent: a read
 * sent before a write answers after it, and would undo the change on screen.
 */
export function useStoredSet() {
  const [members, setMembers] = useState<ReadonlySet<string>>(new Set());
  const latest = useRef(0);

  const apply = useCallback(async (request: Promise<string[]>) => {
    const ticket = ++latest.current;
    try {
      const next = await request;
      if (ticket === latest.current) setMembers(new Set(next));
    } catch {
      // The diff is still readable without them.
    }
  }, []);

  return { members, setMembers, apply };
}
