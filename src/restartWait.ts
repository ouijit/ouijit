import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';
import { holdsRestart, type ChatSessionInfo } from './chat/model';

const SHOWN_NAMES = 5;
const CANCEL = 1;

export interface RestartWaitOptions {
  list(): Promise<Pick<ChatSessionInfo, 'id' | 'role' | 'label' | 'status' | 'background'>[]>;
  interrupt(id: string): Promise<void>;
  /** A message box that closes as if cancelled when `signal` aborts, as Electron's does. */
  show(options: MessageBoxOptions): Promise<MessageBoxReturnValue>;
  pollMs?: number;
}

function sheet(working: Pick<ChatSessionInfo, 'role' | 'label'>[], signal: AbortSignal): MessageBoxOptions {
  const names = working
    .slice(0, SHOWN_NAMES)
    .map((chat) => chat.label || (chat.role === 'home' ? 'Chat' : 'Untitled chat'));
  const more = working.length - names.length;
  return {
    type: 'none',
    message: `Waiting for ${working.length} ${working.length === 1 ? 'chat' : 'chats'} to finish…`,
    detail: [...names, ...(more > 0 ? [`and ${more} more`] : []), '', 'Ouijit restarts once they finish.'].join('\n'),
    buttons: ['Restart Now', 'Cancel'],
    defaultId: CANCEL,
    cancelId: CANCEL,
    signal,
  };
}

/**
 * Before an update restarts Ouijit: true at once when no chat is working, true
 * once the ones working finish or the user stops them with Restart Now, and
 * false if the user cancels. While waiting, a sheet names what it waits for.
 */
export async function waitForChatsBeforeRestart(options: RestartWaitOptions): Promise<boolean> {
  const working = async () => (await options.list().catch(() => [])).filter(holdsRestart);
  for (;;) {
    const now = await working();
    if (now.length === 0) return true;
    const shownIds = now.map((chat) => chat.id).join();
    const changed = new AbortController();
    const watch = setInterval(() => {
      void working().then((later) => {
        if (later.map((chat) => chat.id).join() !== shownIds) changed.abort();
      });
    }, options.pollMs ?? 1000);
    const { response } = await options.show(sheet(now, changed.signal)).finally(() => clearInterval(watch));
    if (changed.signal.aborted) continue;
    if (response === CANCEL) return false;
    await Promise.all(now.map((chat) => options.interrupt(chat.id).catch(() => undefined)));
    return true;
  }
}
