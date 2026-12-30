import * as fs from 'node:fs';
import * as path from 'node:path';
import { chatHost } from '../chat/host';
import type { CardSession, ChatSessionInfo } from '../chat/model';
import { getTaskByNumber } from '../db';
import { getOuidDir } from '../paths';
import type { CardState } from '../types';

let cards: Record<string, CardState> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function file(): string {
  return path.join(getOuidDir(), 'cards.json');
}

function load(): Record<string, CardState> {
  if (cards) return cards;
  try {
    cards = JSON.parse(fs.readFileSync(file(), 'utf8')) as Record<string, CardState>;
  } catch {
    cards = {};
  }
  return cards;
}

function save(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(flushCards, 500);
}

export function flushCards(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (cards) fs.writeFileSync(file(), JSON.stringify(cards), { mode: 0o600 });
}

export function cardStates(): Record<string, CardState> {
  return { ...load() };
}

export function setCardState(id: string, state: CardState | null): void {
  const all = load();
  if (state) all[id] = { ...all[id], ...state };
  else delete all[id];
  save();
}

export function forgetCard(id: string): void {
  if (!(id in load())) return;
  delete load()[id];
  save();
}

export function forgetChatCards(matches: (info: ChatSessionInfo) => boolean): void {
  const ids = Object.entries(load()).flatMap(([id, card]) => (card.chat ? [id] : []));
  for (const { info } of chatHost.cardSessions(ids)) if (matches(info)) forgetCard(info.id);
}

/** Every live chat, and each stopped one with a card whose task is still open; a card left on a finished task, or whose chat is gone, is forgotten. */
export async function cardChats(): Promise<CardSession[]> {
  const ids = Object.entries(load()).flatMap(([id, card]) => (card.chat ? [id] : []));
  const sessions = chatHost.cardSessions(ids);
  const kept = await Promise.all(
    sessions.map(async ({ info, live }) => {
      if (live || info.taskId == null) return true;
      const task = await getTaskByNumber(info.projectPath, info.taskId);
      return !!task && task.status !== 'done';
    }),
  );
  sessions.forEach(({ info }, index) => kept[index] || forgetCard(info.id));
  const found = new Set(sessions.map(({ info }) => info.id));
  for (const id of ids) if (!found.has(id)) forgetCard(id);
  return sessions.filter((_, index) => kept[index]);
}
