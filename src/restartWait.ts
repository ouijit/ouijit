import { holdsRestart, type ChatSessionInfo } from './chat/model';

/** The chats a restart would cut off mid-turn or mid-question, by the names the user knows them by. */
export function chatsHoldingRestart(
  chats: Pick<ChatSessionInfo, 'id' | 'role' | 'label' | 'status' | 'background'>[],
): { id: string; label: string }[] {
  return chats
    .filter(holdsRestart)
    .map((chat) => ({ id: chat.id, label: chat.label || (chat.role === 'home' ? 'Chat' : 'Untitled chat') }));
}
