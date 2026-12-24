import { randomUUID } from 'node:crypto';
import { getAutomationRepo } from '../db';
import type { AutomationDefinition } from './definition';
import { callerColumns } from './caller';
import type { Caller, DeliverySource, DeliveryStatus } from './types';

export const DUPLICATE_WINDOW_MS = 24 * 60 * 60_000;
export const PENDING_LIMIT = 100;
export const MAX_PAYLOAD_BYTES = 256 * 1024;
const HOUR_MS = 60 * 60_000;

export interface Delivery {
  source: DeliverySource;
  /** The idempotency key; absent for one that is never a repeat. */
  key?: string;
  /** What woke the run, in words: "Schedule", "T-677 moved to In review". */
  words: string;
  payload?: string;
  caller?: Caller | null;
}

export class PayloadTooLarge extends Error {
  constructor() {
    super(`A payload is at most ${MAX_PAYLOAD_BYTES / 1024} KB`);
  }
}

let wake: (id: string) => void = () => {};

/** What runs an automation once a delivery is accepted for it. */
export function onAccepted(fn: (id: string) => void): void {
  wake = fn;
}

/**
 * Every trigger's way in. A delivery is logged with what became of it, and an
 * accepted one waits, with any others, for the automation's next run.
 */
export function deliver(
  def: AutomationDefinition,
  delivery: Delivery,
  now = Date.now(),
): { status: DeliveryStatus; delivery: number } {
  if (delivery.payload !== undefined && Buffer.byteLength(delivery.payload) > MAX_PAYLOAD_BYTES) {
    throw new PayloadTooLarge();
  }
  const repo = getAutomationRepo();
  const manual = delivery.source === 'manual';
  const key = delivery.key ?? `${delivery.source}:${randomUUID()}`;
  const status: DeliveryStatus =
    !manual && def.state !== 'active'
      ? 'paused'
      : repo.seen(def.id, key, now - DUPLICATE_WINDOW_MS)
        ? 'duplicate'
        : !manual && repo.acceptedSince(def.id, now - HOUR_MS) >= def.cap
          ? 'capped'
          : repo.pending(def.id).length >= PENDING_LIMIT
            ? 'refused'
            : 'accepted';
  const row = repo.addDelivery({
    automation_id: def.id,
    at: now,
    source: delivery.source,
    key,
    words: delivery.words,
    payload: delivery.payload ?? null,
    status,
    run_id: null,
    ...callerColumns(delivery.caller),
  });
  if (status === 'accepted') wake(def.id);
  return { status, delivery: row.id };
}

/** A delivery for a machine that could not take it, logged here so the caller sees why nothing ran. */
export function logSkipped(automationId: string, delivery: Delivery, now = Date.now()): void {
  getAutomationRepo().addDelivery({
    automation_id: automationId,
    at: now,
    source: delivery.source,
    key: delivery.key ?? `${delivery.source}:${randomUUID()}`,
    words: delivery.words,
    payload: delivery.payload ?? null,
    status: 'skipped',
    run_id: null,
    ...callerColumns(delivery.caller),
  });
}

/** The key a call is deduplicated by: its own, else its payload's `id`. */
export function callKey(key: string | undefined, payload: string | undefined): string | undefined {
  if (key) return key;
  if (!payload) return undefined;
  try {
    const parsed = JSON.parse(payload) as { id?: unknown };
    if (parsed && typeof parsed === 'object' && (typeof parsed.id === 'string' || typeof parsed.id === 'number')) {
      return String(parsed.id);
    }
  } catch {
    /* not JSON: no key of its own */
  }
  return undefined;
}
