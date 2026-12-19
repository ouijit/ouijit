import log from 'electron-log/renderer';
import { useChatStore } from '../../stores/chatStore';
import { useProjectStore } from '../../stores/projectStore';
import { useAppStore } from '../../stores/appStore';
import { disposeHomePanelHost } from './homeChatPanels';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useUIStore } from '../../stores/uiStore';
import { generateId } from '../../utils/ids';
import { HOME_CHAT_ID_PREFIX } from '../../chat/preferences';
import { NO_CAPABILITIES } from '../../chat/model';

const chatLog = log.scope('homeChatActions');

/** Chat runs from launch, so it hears about work it did not start. */
export async function startHomeChat(): Promise<void> {
  try {
    useChatStore.getState().adopt(await window.api.homeChat.start());
    useHomeChatStore.getState().set(await window.api.homeChat.list());
  } catch (error) {
    chatLog.error('chat failed to start', { error: String(error) });
  }
}

/** Shown at once, empty and starting; the agent comes up behind it. */
export async function newHomeChat(): Promise<void> {
  const store = useHomeChatStore.getState();
  const id = generateId(HOME_CHAT_ID_PREFIX.slice(0, -1));
  const previous = useChatStore.getState().sessions[store.currentId]?.info;
  useChatStore.getState().adopt({
    info: {
      id,
      role: 'home',
      agent: previous?.agent ?? 'claude',
      agentSessionId: null,
      projectPath: previous?.projectPath ?? '',
      cwd: previous?.cwd ?? '',
      worktreePath: null,
      sandbox: previous?.sandbox ?? null,
      taskId: null,
      status: 'starting',
      capabilities: NO_CAPABILITIES,
      models: [],
      efforts: [],
      modes: [],
      commands: [],
    },
    nodes: [],
    seq: 0,
  });
  store.set({ currentId: id, chats: store.chats, pinnedIds: store.pinnedIds, following: store.following });
  useAppStore.getState().select({ kind: 'chat' });
  try {
    useChatStore.getState().adopt(await window.api.homeChat.create(id));
  } catch (error) {
    useProjectStore.getState().addToast(String(error), 'error');
  }
}

export function confirmChatTrash(title: string): Promise<boolean> {
  return useUIStore.getState().requestConfirm({
    title: `Move “${title}” to the trash?`,
    lines: ['It goes to the trash with its whole conversation.', 'Restore it from Settings › Trash within 30 days.'],
    confirmLabel: 'Move to Trash',
  });
}

export function chatTrashed(undo: () => void): void {
  useProjectStore.getState().addToast('Conversation moved to trash', {
    type: 'success',
    durationMs: 8000,
    actionLabel: 'Undo',
    onAction: undo,
  });
}

/**
 * To the trash, confirmed first when it holds a conversation, and undoable
 * for a few seconds after. One is listed only once it has been asked
 * something, so a listed one always holds one.
 */
export async function deleteHomeChat(id: string): Promise<void> {
  const chat = useHomeChatStore.getState().chats.find((c) => c.id === id);
  if (chat && !(await confirmChatTrash(chat.title))) return;
  try {
    useHomeChatStore.getState().set(await window.api.homeChat.delete(id));
  } catch (error) {
    useProjectStore.getState().addToast(String(error), 'error');
    return;
  }
  chatTrashed(() => void restoreHomeChat(id));
  useChatStore.getState().forget(id);
  disposeHomePanelHost(id);
}

export async function restoreHomeChat(id: string): Promise<void> {
  try {
    useHomeChatStore.getState().set(await window.api.homeChat.restore(id));
  } catch (error) {
    useProjectStore.getState().addToast(String(error), 'error');
  }
}

/** Open one of Chat's conversations, resuming its agent in place of the current one's. */
export async function openHomeChat(id: string): Promise<void> {
  useAppStore.getState().select({ kind: 'chat' });
  const store = useHomeChatStore.getState();
  if (id === store.currentId) return;
  // Shown at once, from its stored transcript; the agent catches up behind it.
  store.set({ currentId: id, chats: store.chats, pinnedIds: store.pinnedIds, following: store.following });
  try {
    useChatStore.getState().adopt(await window.api.homeChat.switch(id));
  } catch (error) {
    useProjectStore.getState().addToast(String(error), 'error');
  }
}

/** Its agent again on the same conversation, after it stopped or failed. */
export async function restartHomeChat(): Promise<void> {
  try {
    useChatStore.getState().adopt(await window.api.homeChat.restart());
  } catch (error) {
    useProjectStore.getState().addToast(String(error), 'error');
  }
}
