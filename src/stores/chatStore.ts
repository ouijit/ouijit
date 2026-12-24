import { create } from 'zustand';
import log from 'electron-log/renderer';
import {
  applyChatEvent,
  type ChatNode,
  type ChatSessionInfo,
  type ChatSnapshot,
  type SequencedChatEvent,
  type CardChatSummary,
} from '../chat/model';
import type { ChatHookType } from '../chat/preferences';

const chatLog = log.scope('chatStore');

export async function loadCardChats(projectPath: string): Promise<void> {
  try {
    const chats = await window.api.chat.cardChats(projectPath);
    useChatStore.setState((s) => ({ cardChats: { ...s.cardChats, [projectPath]: chats } }));
  } catch (error) {
    chatLog.warn('could not list task chats', { projectPath, error: String(error) });
  }
}

interface ChatSessionState {
  info: ChatSessionInfo;
  /** Null until the transcript is read; until then only the session's info follows its events. */
  nodes: ChatNode[] | null;
  seq: number;
}

/** A chat hook's message, held until its script has run. */
export type SetupState = { text: string; hookType: ChatHookType; status: 'running' | 'failed' };

interface ChatStore {
  sessions: Record<string, ChatSessionState>;
  setup: Record<string, SetupState>;
  /** Unsent composer text per card, which `ouijit` and a switch between surfaces both preserve. */
  drafts: Record<string, string>;
  /** Each project's card chats, as the main process last listed them. */
  cardChats: Record<string, CardChatSummary[]>;
  /** A message sent earlier, being edited in the composer, and the draft it set aside. */
  editing: Record<string, { messageId: string; setAside: string }>;
  adopt: (snapshot: ChatSnapshot) => void;
  /** Sessions known by their info alone, in one update; one already known is left as it is. */
  know: (infos: ChatSessionInfo[]) => void;
  patchInfo: (id: string, patch: Partial<ChatSessionInfo>) => void;
  apply: (id: string, event: SequencedChatEvent) => void;
  forget: (id: string) => void;
  setSetup: (id: string, setup: SetupState | null) => void;
  setDraft: (id: string, text: string) => void;
  /** Loads a sent message into the composer; nothing is rewound until it is sent. */
  startEdit: (id: string, message: { id: string; text: string }) => void;
  /** Puts back the draft the edit set aside. */
  endEdit: (id: string) => void;
}

export const useChatStore = create<ChatStore>()((set, get) => ({
  sessions: {},
  setup: {},
  drafts: {},
  cardChats: {},
  editing: {},

  adopt: (snapshot) =>
    set((s) => ({
      sessions: {
        ...s.sessions,
        [snapshot.info.id]: { info: snapshot.info, nodes: snapshot.nodes, seq: snapshot.seq },
      },
    })),

  know: (infos) =>
    set((s) => {
      const sessions = { ...s.sessions };
      for (const info of infos) sessions[info.id] ??= { info, nodes: null, seq: 0 };
      return { sessions };
    }),

  patchInfo: (id, patch) =>
    set((s) => {
      const current = s.sessions[id];
      return current ? { sessions: { ...s.sessions, [id]: { ...current, info: { ...current.info, ...patch } } } } : {};
    }),

  apply: (id, { seq, event }) => {
    const current = get().sessions[id];
    if (!current) return;
    if (!current.nodes) {
      if (event.type === 'session') get().patchInfo(id, event.patch);
      return;
    }
    if (seq <= current.seq) return;
    if (seq !== current.seq + 1) {
      void resync(id, current.seq);
      return;
    }
    const next = { info: current.info, nodes: [...current.nodes] };
    applyChatEvent(next, event);
    set((s) => ({ sessions: { ...s.sessions, [id]: { ...next, seq } } }));
  },

  forget: (id) =>
    set((s) => {
      const { [id]: _session, ...sessions } = s.sessions;
      const { [id]: _setup, ...setup } = s.setup;
      return { sessions, setup };
    }),

  setSetup: (id, setup) =>
    set((s) => {
      if (setup) return { setup: { ...s.setup, [id]: setup } };
      const { [id]: _removed, ...rest } = s.setup;
      return { setup: rest };
    }),

  setDraft: (id, text) => set((s) => ({ drafts: { ...s.drafts, [id]: text } })),

  startEdit: (id, message) =>
    set((s) => ({
      editing: {
        ...s.editing,
        [id]: { messageId: message.id, setAside: s.editing[id]?.setAside ?? s.drafts[id] ?? '' },
      },
      drafts: { ...s.drafts, [id]: message.text },
    })),

  endEdit: (id) =>
    set((s) => {
      const { [id]: was, ...editing } = s.editing;
      if (!was) return {};
      return { editing, drafts: { ...s.drafts, [id]: was.setAside } };
    }),
}));

const resyncing = new Set<string>();

/** A gap in sequence numbers means events were missed: replay what the host still holds, or take a fresh snapshot. */
async function resync(id: string, after: number): Promise<void> {
  if (resyncing.has(id)) return;
  resyncing.add(id);
  try {
    const missed = await window.api.chat.since(id, after);
    if (missed) {
      for (const event of missed) useChatStore.getState().apply(id, event);
    } else {
      const snapshot = await window.api.chat.snapshot(id);
      if (snapshot) useChatStore.getState().adopt(snapshot);
    }
  } catch (error) {
    chatLog.warn('chat resync failed', { id, error: String(error) });
  } finally {
    resyncing.delete(id);
  }
}

/** Fetch whatever a chat missed while ouid was out of reach. */
export function catchUpChat(id: string): Promise<void> {
  const current = useChatStore.getState().sessions[id];
  return current?.nodes ? resync(id, current.seq) : Promise.resolve();
}

const reading = new Map<string, Promise<void>>();

/** A chat's transcript, read once something needs it. */
export function readTranscript(id: string): Promise<void> {
  if (useChatStore.getState().sessions[id]?.nodes) return Promise.resolve();
  let read = reading.get(id);
  if (!read) {
    read = window.api.chat
      .snapshot(id)
      .then((snapshot) => {
        if (snapshot && !useChatStore.getState().sessions[id]?.nodes) useChatStore.getState().adopt(snapshot);
      })
      .catch((error: unknown) => chatLog.warn('could not read a transcript', { id, error: String(error) }))
      .finally(() => reading.delete(id));
    reading.set(id, read);
  }
  return read;
}

let listening = false;

/** Feed every chat event from the main process into the store. Once per window. */
export function listenForChatEvents(
  onEvent?: (id: string, event: SequencedChatEvent, before: ChatSessionInfo | undefined) => void,
): void {
  if (listening) return;
  listening = true;
  window.api.chat.onEvent((id, event) => {
    const before = useChatStore.getState().sessions[id]?.info;
    useChatStore.getState().apply(id, event);
    onEvent?.(id, event, before);
  });
}
