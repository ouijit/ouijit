import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useWaitingStore, type Waiting } from '../../stores/waitingStore';
import { useTerminalStore, type AskRunView } from '../../stores/terminalStore';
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
  const displays = useTerminalStore((s) => s.displayStates);
  const followers = useMemo(() => {
    const bySubject = new Map<string, string>();
    for (const [chat, refs] of Object.entries(following)) {
      for (const ref of refs) bySubject.set('chat' in ref ? ref.chat : taskKey(ref.projectPath, ref.taskNumber), chat);
    }
    return bySubject;
  }, [following]);
  return (from, subject) => {
    const display = displays[from];
    return followers.get(subject ?? (display?.taskId != null ? taskKey(display.projectPath, display.taskId) : from));
  };
}

/** Asks running beside the work a chat follows, by who asked. */
export function useFollowedRuns(chat: string): { from: string; run: AskRunView }[] {
  const followerOf = useFollowerOf();
  const displays = useTerminalStore((s) => s.displayStates);
  return Object.values(displays).flatMap((display) =>
    display.ptyId !== chat && followerOf(display.ptyId) === chat
      ? display.askRuns.filter((run) => run.status === 'running').map((run) => ({ from: display.ptyId, run }))
      : [],
  );
}

/** What shows on a card or chat: what it asked, and what the work it follows asked. */
export function useWaitingAt(id: string): Waiting[] {
  const places = usePlaces();
  return useWaitingStore(useShallow((s) => s.items.filter((item) => places(item).includes(id))));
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
