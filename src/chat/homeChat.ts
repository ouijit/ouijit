import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { deleteGlobalSetting, getChatRepo, getGlobalSetting, setGlobalSetting } from '../db';
import { getLogger } from '../logger';
import { homeChatDir } from './homeChatDir';
import { readDefinition } from '../automations/folder';
import { isValidId } from '../automations/definition';
import { endSessions } from '../ouid/sessions';
import { trashItem } from '../platform';
import { chatHost, isProjectChat } from './host';
import { findChat } from './lookup';
import { HOME_CHAT_INSTRUCTIONS } from './homeChatInstructions';
import {
  automationOfPin,
  CHAT_SETTING_KEYS,
  HOME_CHAT_ID_PREFIX,
  HOME_CHAT_SETTING_KEYS,
  UNTITLED_CHAT,
  homeChatPanelsKey,
  parseHomeChatSettings,
  taskOfKey,
  titleFromMessage,
  type FollowedRef,
  type HomeChatSettings,
  type HomeChatState,
  type HomeChatSummary,
} from './preferences';
import { stillWorking, type ChatSessionInfo, type ChatSnapshot } from './model';

export { homeChatDir };

const chatLog = getLogger().scope('chat:home');

/** One of Chat's conversations, by the role its session was created with, and not in the trash. */
export function isHomeChat(id: string): boolean {
  return chatHost.roleOf(id) === 'home' && !getChatRepo().get(id)?.trashed_at;
}

export function isPinnable(id: string): boolean {
  if (isHomeChat(id)) return true;
  const folder = automationOfPin(id);
  // Another machine's is pinned here on its word; it drops from the band once that machine no longer lists it.
  if (folder) {
    const id = path.basename(folder);
    return folder.startsWith('ssh://') || (isValidId(id) && readDefinition(id)?.project === null);
  }
  const row = getChatRepo().get(id);
  return isProjectChat(row) && !row.trashed_at;
}

function isTrashedHomeChat(id: string): boolean {
  const row = getChatRepo().get(id);
  return row?.role === 'home' && !!row.trashed_at;
}

/**
 * Whether an API caller is Chat. A session's token lives as long as its
 * agent, so a caller is always a running session, and nothing stored is read.
 */
export function callerIsHomeChat(id: string): boolean {
  return chatHost.list().some((info) => info.id === id && info.role === 'home');
}

export async function loadHomeChatSettings(): Promise<HomeChatSettings> {
  const stored = new Map<string, string | undefined>();
  await Promise.all(
    Object.values(HOME_CHAT_SETTING_KEYS).map(async (key) => stored.set(key, await getGlobalSetting(key))),
  );
  return parseHomeChatSettings((key) => stored.get(key));
}

/**
 * A conversation's own folder, where its agent works and what its sandbox
 * grants. Chat's settings, sandbox ones included, are kept against
 * `homeChatDir()`, which every conversation shares as its project.
 */
export function conversationDir(id: string): string {
  return path.join(homeChatDir(), 'conversations', id);
}

let current: string | null = null;
const listeners = new Set<(state: HomeChatState) => void>();

/** The conversation Chat is in: the one chosen last, else the newest stored, else a new one. */
export async function currentHomeChatId(): Promise<string> {
  if (current) return current;
  const chosen = await getGlobalSetting(HOME_CHAT_SETTING_KEYS.current);
  current = chosen && isHomeChat(chosen) ? chosen : (getChatRepo().listHome()[0]?.id ?? newId());
  return current;
}

export function _resetHomeChatForTesting(): void {
  current = null;
}

/** Synchronous, for callers on the event path; null until the first start. */
export function homeChatCurrent(): string | null {
  return current;
}

function newId(): string {
  return `${HOME_CHAT_ID_PREFIX}${randomUUID()}`;
}

function summary(id: string, info: ChatSessionInfo, createdAt: string): HomeChatSummary {
  const live = chatHost.snapshot(id)?.nodes.findLast((node) => node.kind === 'user_message')?.createdAt;
  const activeAt = live ?? getChatRepo().lastTurnAt(id) ?? Date.parse(createdAt);
  const working = chatHost.isLive(id) && stillWorking(info);
  return { id, title: info.label || UNTITLED_CHAT, createdAt, activeAt, working };
}

/** Stored rows lag a running session by a flush, so a live session's own info wins. */
export async function homeChatState(): Promise<HomeChatState> {
  const currentId = await currentHomeChatId();
  const chats = getChatRepo()
    .listHome()
    .map((row) =>
      summary(
        row.id,
        chatHost.isLive(row.id) ? chatHost.snapshot(row.id)!.info : (JSON.parse(row.info) as ChatSessionInfo),
        row.created_at,
      ),
    );
  const live = chatHost.snapshot(currentId);
  if (live && !chats.some((chat) => chat.id === currentId)) {
    chats.push(summary(currentId, live.info, new Date().toISOString()));
  }
  // Most recently active first, so a conversation still going does not sink as new ones start.
  chats.sort((a, b) => b.activeAt - a.activeAt);
  const following: Record<string, FollowedRef[]> = {};
  for (const { chatId, subject } of getChatRepo().allFollowing()) {
    const info = taskOfKey(subject) ? null : await findChat(subject).catch(() => null);
    const ref =
      taskOfKey(subject) ?? (info && { chat: subject, projectPath: info.projectPath, label: info.label ?? '' });
    if (ref) (following[chatId] ??= []).push(ref);
  }
  const pinnedIds = await pinnedHomeChatIds();
  // An untitled conversation is listed only while it is open, unless it is pinned.
  const listed = chats.filter(
    (chat) => chat.title !== UNTITLED_CHAT || chat.id === currentId || pinnedIds.includes(chat.id),
  );
  return { currentId, chats: listed, pinnedIds, following };
}

/** Null until the first conversation is created, which is pinned then. */
async function storedPins(): Promise<string[] | null> {
  const raw = await getGlobalSetting(HOME_CHAT_SETTING_KEYS.pinned);
  if (raw === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export async function pinnedHomeChatIds(): Promise<string[]> {
  return ((await storedPins()) ?? []).filter(isPinnable);
}

async function writePins(ids: string[]): Promise<void> {
  await setGlobalSetting(HOME_CHAT_SETTING_KEYS.pinned, JSON.stringify(ids));
}

export async function pinHomeChat(id: string): Promise<HomeChatState> {
  if (!isPinnable(id)) throw new Error(`Not a chat that can be pinned: ${id}`);
  const pins = await pinnedHomeChatIds();
  if (!pins.includes(id)) await writePins([...pins, id]);
  await announce();
  return homeChatState();
}

export async function unpinHomeChat(id: string): Promise<HomeChatState> {
  await writePins((await pinnedHomeChatIds()).filter((pin) => pin !== id));
  await announce();
  return homeChatState();
}

/** Ids that cannot be pinned are left out. */
export async function setPinnedHomeChats(ids: string[]): Promise<HomeChatState> {
  await writePins([...new Set(ids)].filter(isPinnable));
  await announce();
  return homeChatState();
}

export function onHomeChatChange(listener: (state: HomeChatState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tell the window what Chat's conversations are and what they follow, after either changes. */
export async function announce(): Promise<void> {
  const state = await homeChatState();
  for (const listener of listeners) listener(state);
}

async function choose(id: string): Promise<void> {
  current = id;
  await setGlobalSetting(HOME_CHAT_SETTING_KEYS.current, id);
}

async function startConversation(id: string, eager: boolean | undefined, background = false): Promise<ChatSnapshot> {
  const dir = conversationDir(id);
  const [settings] = await Promise.all([loadHomeChatSettings(), fs.mkdir(dir, { recursive: true })]);
  const snapshot = await chatHost.start({
    id,
    agent: settings.agent,
    projectPath: homeChatDir(),
    cwd: dir,
    taskId: null,
    sandbox: settings.sandbox,
    label: UNTITLED_CHAT,
    instructions: [HOME_CHAT_INSTRUCTIONS, settings.instructions.trim()].filter(Boolean).join('\n\n'),
    role: 'home',
    reconfigure: true,
    eager,
    background,
  });
  void announce();
  return snapshot;
}

/** Start Chat's current conversation, or resume it, under its settings. */
export async function startHomeChat(options: { eager?: boolean } = {}): Promise<ChatSnapshot> {
  const id = await currentHomeChatId();
  const creating = !chatHost.roleOf(id);
  const snapshot = await startConversation(id, options.eager);
  if (creating && (await storedPins()) === null) {
    await writePins([id]);
    void announce();
  }
  return snapshot;
}

/** `id` lets the caller show the conversation before this returns; it has to be new. */
export async function newHomeChat(id = newId()): Promise<ChatSnapshot> {
  if (chatHost.roleOf(id)) throw new Error(`There is already a session ${id}`);
  await choose(id);
  return startConversation(id, true);
}

/** Every conversation keeps running while another is on screen; this only changes which one that is. */
export async function switchHomeChat(id: string): Promise<ChatSnapshot> {
  if (!isHomeChat(id)) throw new Error(`Not one of Chat's conversations: ${id}`);
  await choose(id);
  return startConversation(id, true);
}

/** A conversation not running, started to take what it has been sent. */
export async function resumeHomeChat(id: string): Promise<void> {
  if (!isHomeChat(id) || chatHost.isLive(id)) return;
  if ((await getGlobalSetting(CHAT_SETTING_KEYS.enabled)) !== '1') return;
  await startConversation(id, true, true);
}

/** Its agent again on the conversation on screen, after it stopped or failed. */
export async function restartHomeChat(): Promise<ChatSnapshot> {
  const id = await currentHomeChatId();
  await chatHost.stop(id);
  return startConversation(id, true);
}

const restartWhenFree = new Set<string>();

/**
 * Agent, sandbox and instructions reach an agent only at launch, so a
 * settings change restarts every running conversation: now if it is free,
 * else once its work is over, since restarting ends whatever it left running.
 * One not running takes the new settings when it next starts.
 */
export async function reconfigureHomeChats(): Promise<ChatSnapshot> {
  await Promise.all(
    chatHost.list().flatMap((info) => {
      if (info.role !== 'home') return [];
      if (!stillWorking(info)) return [restartConversation(info.id)];
      restartWhenFree.add(info.id);
      return [];
    }),
  );
  const id = await currentHomeChatId();
  return chatHost.snapshot(id) ?? startConversation(id, true);
}

/** Held for a restart: what it is sent waits until it is back. */
export function restartingHomeChat(id: string): boolean {
  return restartWhenFree.has(id);
}

async function restartConversation(id: string): Promise<void> {
  restartWhenFree.delete(id);
  await chatHost.stop(id);
  await startConversation(id, true);
}

/**
 * To the trash, transcript and folder kept. Deleting the open conversation
 * moves to the most recent other one, or to a new one when it was the last.
 */
export async function trashHomeChat(id: string): Promise<HomeChatState> {
  if (!isHomeChat(id)) throw new Error(`Not one of Chat's conversations: ${id}`);
  const wasCurrent = (await currentHomeChatId()) === id;
  await chatHost.trash(id);
  await endSessions({ sessionId: id });
  // Restoring it does not pin it again.
  await writePins((await pinnedHomeChatIds()).filter((pin) => pin !== id));
  if (wasCurrent) {
    const next = getChatRepo().listHome()[0]?.id ?? newId();
    await choose(next);
    await startConversation(next, true);
  }
  await announce();
  return homeChatState();
}

/** Back in the list, with all it held, and not opened. */
export async function restoreHomeChat(id: string): Promise<HomeChatState> {
  if (!isTrashedHomeChat(id)) throw new Error(`No conversation ${id} in the trash`);
  getChatRepo().restore(id);
  await announce();
  return homeChatState();
}

/** Its transcript gone for good, and its folder to the system Trash. */
export async function purgeHomeChat(id: string): Promise<void> {
  if (!isTrashedHomeChat(id)) throw new Error(`No conversation ${id} in the trash`);
  await chatHost.discard(id);
  deleteGlobalSetting(homeChatPanelsKey(id));
  await trashFolder(conversationDir(id));
}

export async function renameHomeChat(id: string, title: string): Promise<void> {
  if (!isHomeChat(id)) throw new Error(`Not one of Chat's conversations: ${id}`);
  const trimmed = title.trim();
  if (!trimmed) throw new Error('A title cannot be empty');
  if (!chatHost.setLabel(id, trimmed)) throw new Error(`No conversation ${id}`);
  await announce();
}

/**
 * A conversation takes its title from the first thing it was asked, cut
 * short at once and then summed up by its agent, and
 * `/clear` in one starts another rather than emptying it. Once per process.
 */
export function installHomeChat(): void {
  chatHost.onClear = clearStartsAnother;
  chatHost.subscribe((sessionId, { event }) => {
    if (!isHomeChat(sessionId)) return;
    if (event.type === 'session' && (event.patch.status !== undefined || event.patch.background !== undefined)) {
      const info = chatHost.snapshot(sessionId)?.info;
      if (info && restartWhenFree.has(sessionId) && !stillWorking(info) && info.status !== 'starting') {
        void restartConversation(sessionId);
      }
      // Whether it is working shows on its row.
      void announce();
      return;
    }
    // A turn beginning, typed or woken, moves its conversation up the list.
    if (event.type === 'node' && event.node.kind === 'user_message') void announce();
  });
  chatHost.subscribe((sessionId, { event }) => {
    if (event.type === 'node' && event.node.kind === 'user_message' && !event.node.wake) {
      nameUntitled(sessionId, event.node.text);
    }
  });
}

/** Any chat with no task takes its name from the first thing it is asked, cut short at once and then summed up. */
function nameUntitled(id: string, message: string): void {
  const info = chatHost.snapshot(id)?.info;
  if (!info || (info.label && info.label !== UNTITLED_CHAT)) return;
  const placeholder = titleFromMessage(message);
  const relabel = (label: string) => {
    chatHost.setLabel(id, label);
    if (isHomeChat(id)) void announce();
  };
  relabel(placeholder);
  void chatHost.suggestTitle(id, message).then((title) => {
    // Unless the user renamed it meanwhile.
    if (title && chatHost.snapshot(id)?.info.label === placeholder) relabel(title);
  });
}

async function trashFolder(dir: string): Promise<void> {
  if (!existsSync(dir)) return;
  try {
    await trashItem(dir);
  } catch (error) {
    chatLog.warn('conversation folder was not trashed', { dir, error: String(error) });
  }
}

async function clearStartsAnother(id: string): Promise<boolean> {
  if (!isHomeChat(id)) return false;
  await newHomeChat();
  return true;
}
