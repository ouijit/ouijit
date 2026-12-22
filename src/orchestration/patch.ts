import type {
  OrchAutomation,
  OrchChat,
  OrchPr,
  OrchTask,
  OrchestrationPart,
  OrchestrationPatch,
  OrchestrationSnapshot,
} from './types';

type Keyed = { chats: OrchChat; tasks: OrchTask; automations: OrchAutomation; prs: OrchPr };
type Collection = keyof Keyed;

const COLLECTIONS: Collection[] = ['chats', 'tasks', 'automations', 'prs'];

const keyOf = (item: OrchChat | OrchTask | OrchAutomation | OrchPr): string => ('key' in item ? item.key : item.id);

export function emptyPart(host: string, name: string, state: OrchestrationPart['state'] = 'live'): OrchestrationPart {
  return { host, name, state, version: 0, chats: [], tasks: [], automations: [], prs: [], follows: [] };
}

/** The patch that turns `before` into `after`, or null when nothing differs. */
export function diffPart(before: OrchestrationPart, after: OrchestrationPart): OrchestrationPatch | null {
  const patch: OrchestrationPatch = { host: after.host, version: before.version + 1 };
  let changed = false;
  if (before.state !== after.state) {
    patch.state = after.state;
    changed = true;
  }
  for (const name of COLLECTIONS) {
    const old = new Map((before[name] as Keyed[Collection][]).map((item) => [keyOf(item), JSON.stringify(item)]));
    const set = (after[name] as Keyed[Collection][]).filter((item) => old.get(keyOf(item)) !== JSON.stringify(item));
    const kept = new Set((after[name] as Keyed[Collection][]).map(keyOf));
    const remove = [...old.keys()].filter((key) => !kept.has(key));
    if (!set.length && !remove.length) continue;
    (patch as unknown as Record<Collection, { set?: unknown[]; remove?: string[] }>)[name] = {
      ...(set.length && { set }),
      ...(remove.length && { remove }),
    };
    changed = true;
  }
  if (JSON.stringify(before.follows) !== JSON.stringify(after.follows)) {
    patch.follows = after.follows;
    changed = true;
  }
  if ((before.prTrouble ?? null) !== (after.prTrouble ?? null)) {
    patch.prTrouble = after.prTrouble ?? null;
    changed = true;
  }
  return changed ? patch : null;
}

/** A part with the patch applied, or null when the patch does not follow on from it and a fresh one is needed. */
export function applyToPart(part: OrchestrationPart | undefined, patch: OrchestrationPatch): OrchestrationPart | null {
  if (patch.reset) return { ...patch.reset, version: patch.version };
  if (!part || patch.version !== part.version + 1) return null;
  const next: OrchestrationPart = { ...part, version: patch.version };
  if (patch.state) next.state = patch.state;
  for (const name of COLLECTIONS) {
    const change = patch[name] as { set?: Keyed[Collection][]; remove?: string[] } | undefined;
    if (!change) continue;
    const byKey = new Map((part[name] as Keyed[Collection][]).map((item) => [keyOf(item), item]));
    for (const key of change.remove ?? []) byKey.delete(key);
    for (const item of change.set ?? []) byKey.set(keyOf(item), item);
    (next as unknown as Record<Collection, unknown[]>)[name] = [...byKey.values()];
  }
  if (patch.follows) next.follows = patch.follows;
  if (patch.prTrouble !== undefined) next.prTrouble = patch.prTrouble;
  return next;
}

/** The snapshot with one part's patch applied, or null when that part has to be read afresh. */
export function applyPatch(snapshot: OrchestrationSnapshot, patch: OrchestrationPatch): OrchestrationSnapshot | null {
  const index = snapshot.parts.findIndex((part) => part.host === patch.host);
  const part = applyToPart(index >= 0 ? snapshot.parts[index] : undefined, patch);
  if (!part) return null;
  const parts = [...snapshot.parts];
  if (index >= 0) parts[index] = part;
  else parts.push(part);
  return { parts };
}
