/**
 * ouid's side of the typed contract. Handlers register here, and pushes go to
 * every connected client: the app, and a local ouid following this one as a
 * remote machine. `src/ouid/server.ts` carries both over its socket.
 */

import type { IpcInvokeContract, IpcSendContract, IpcPushContract } from './contract';

type Handler = (...args: unknown[]) => unknown;
export type PushListener = (channel: string, args: unknown[]) => void;

const handlers = new Map<string, Handler>();
const senders = new Map<string, Handler>();
const listeners = new Set<PushListener>();
const taps = new Set<PushListener>();

export function typedHandle<C extends keyof IpcInvokeContract>(
  channel: C,
  handler: (
    ...args: IpcInvokeContract[C]['args']
  ) => Promise<IpcInvokeContract[C]['return']> | IpcInvokeContract[C]['return'],
): void {
  handlers.set(channel, handler as Handler);
}

export function typedOn<C extends keyof IpcSendContract>(
  channel: C,
  handler: (...args: IpcSendContract[C]['args']) => void,
): void {
  senders.set(channel, handler as Handler);
}

export function typedPush<C extends keyof IpcPushContract>(channel: C, ...args: IpcPushContract[C]['args']): void {
  pushRaw(channel, args);
}

/** For the per-terminal channels, whose names are built at runtime. */
export function pushRaw(channel: string, args: unknown[]): void {
  for (const tap of taps) {
    try {
      tap(channel, args);
    } catch {
      // What ouid hears for itself never stops a push reaching its clients.
    }
  }
  for (const listener of listeners) {
    try {
      listener(channel, args);
    } catch {
      // A client that went away mid-push is dropped by its connection.
    }
  }
}

export function onPush(listener: PushListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Hears pushes inside ouid itself, without counting as a client that is listening. */
export function tapPushes(tap: PushListener): () => void {
  taps.add(tap);
  return () => taps.delete(tap);
}

/** Whether anyone is listening, which a request that needs the app's window answers first. */
export function hasPushListeners(): boolean {
  return listeners.size > 0;
}

export function invokeChannels(): string[] {
  return [...handlers.keys()];
}

export function sendChannels(): string[] {
  return [...senders.keys()];
}

export async function invoke(channel: string, args: unknown[]): Promise<unknown> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`No handler for ${channel}`);
  return handler(...args);
}

export function send(channel: string, args: unknown[]): void {
  senders.get(channel)?.(...args);
}

export function _resetIpcForTesting(): void {
  handlers.clear();
  senders.clear();
  listeners.clear();
  taps.clear();
}
