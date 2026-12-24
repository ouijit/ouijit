import log from 'electron-log/renderer';

const resyncLog = log.scope('serverResync');

const resyncs = new Set<() => unknown>();

/**
 * Fetch again whatever this module mirrors from ouid, each time the app
 * reconnects to it. A mirror registered here has to fetch what failed as well
 * as what loaded: a call in flight when ouid went away rejected, and nothing
 * else asks for it again.
 */
export function onResync(resync: () => unknown): () => void {
  resyncs.add(resync);
  return () => resyncs.delete(resync);
}

export async function resyncFromServer(): Promise<void> {
  await Promise.all(
    [...resyncs].map(async (resync) => {
      try {
        await resync();
      } catch (error) {
        resyncLog.warn('could not resync', { error: String(error) });
      }
    }),
  );
}

/** Installed before anything asks ouid for anything, so no reconnect goes unheard. */
export function listenForResync(): () => void {
  return window.api.onOuidReconnected(() => void resyncFromServer());
}
