import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useWaitingStore, type Waiting } from '../../stores/waitingStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { taskKey } from '../../chat/preferences';

/**
 * Where each waiting item shows: on the card that asked, and in the chat that
 * follows its task, or follows the asker where it has no task, as the main
 * process routes that work's news.
 */
export function usePlaces(): (item: Waiting) => string[] {
  const followerOf = useFollowerOf();
  return (item) => {
    const follower = followerOf(item.from, item.kind === 'move' ? taskKey(item.projectPath, item.taskNumber) : null);
    return follower && follower !== item.from ? [item.from, follower] : [item.from];
  };
}

/** The chat following what `from` does: its task, unless `subject` names another, or itself without one. */
export function useFollowerOf(): (from: string, subject?: string | null) => string | undefined {
  const following = useHomeChatStore((s) => s.following);
  const taskKeys = useTerminalStore(
    useShallow((s) =>
      Object.values(s.displayStates).flatMap((d) =>
        d.taskId != null ? [d.ptyId, taskKey(d.projectPath, d.taskId)] : [],
      ),
    ),
  );
  const taskOf = useMemo(() => {
    const byTerminal = new Map<string, string>();
    for (let i = 0; i < taskKeys.length; i += 2) byTerminal.set(taskKeys[i], taskKeys[i + 1]);
    return byTerminal;
  }, [taskKeys]);
  const followers = useMemo(() => {
    const bySubject = new Map<string, string>();
    for (const [chat, refs] of Object.entries(following)) {
      for (const ref of refs) bySubject.set('chat' in ref ? ref.chat : taskKey(ref.projectPath, ref.taskNumber), chat);
    }
    return bySubject;
  }, [following]);
  return (from, subject) => followers.get(subject ?? taskOf.get(from) ?? from);
}

/** What shows on a card or chat: what it asked, and what the work it follows asked. */
export function useWaitingAt(id: string): Waiting[] {
  const places = usePlaces();
  return useWaitingStore(useShallow((s) => s.items.filter((item) => places(item).includes(id))));
}

/** Every card and chat something waits at. */
export function useWaitingPlaces(): string[] {
  const places = usePlaces();
  return useWaitingStore(useShallow((s) => [...new Set(s.items.flatMap(places))]));
}

/** What is shown nowhere on screen, so it is a toast until answered or closed. */
export function useToasted(): Waiting[] {
  const places = usePlaces();
  return useWaitingStore(
    useShallow((s) => s.items.filter((item) => !item.toastHidden && !places(item).some((at) => at in s.shownOn))),
  );
}

/** Where a toast's Go to leads: the chat following the work, where one does, else the card that asked. */
export function usePlaceToGo(item: Waiting): string {
  return usePlaces()(item).at(-1)!;
}
