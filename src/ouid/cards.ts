import * as fs from 'node:fs';
import * as path from 'node:path';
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
