import type { PtyId, PtySpawnOptions, PtySpawnResult } from '../../types';
import { generateId } from '../../utils/ids';

interface PtyHandlers {
  onData(data: string): void;
  onExit(exitCode: number, killed: boolean): void;
}

/** Hears a terminal's output and its end from now on, and holds them until there is something to hand them to. */
export class PtyListener {
  private held: ((to: PtyHandlers) => void)[] = [];
  private to: PtyHandlers | null = null;
  private readonly stops: (() => void)[];

  constructor(ptyId: PtyId) {
    this.stops = [
      window.api.pty.onData(ptyId, (data) => this.hear((to) => to.onData(data))),
      window.api.pty.onExit(ptyId, (exitCode, killed) => this.hear((to) => to.onExit(exitCode, killed))),
    ];
  }

  private hear(event: (to: PtyHandlers) => void): void {
    if (this.to) event(this.to);
    else this.held.push(event);
  }

  /** What was held comes a task later: by then the caller has registered the card or panel it is about. */
  handTo(to: PtyHandlers): void {
    if (this.held.length === 0) {
      this.to = to;
      return;
    }
    setTimeout(() => {
      this.to = to;
      for (const event of this.held.splice(0)) event(to);
    });
  }

  stop(): void {
    for (const stop of this.stops) stop();
    this.held = [];
  }
}

/**
 * Starts a terminal already listening to it: the output of a quick command,
 * exit code included, can reach the window before the reply that names the
 * terminal.
 */
export async function spawnListening(
  options: PtySpawnOptions,
): Promise<{ result: PtySpawnResult; listener: PtyListener }> {
  const ptyId = options.ptyId ?? generateId('pty');
  const listener = new PtyListener(ptyId);
  try {
    const result = await window.api.pty.spawn({ ...options, ptyId });
    if (!result.success) listener.stop();
    return { result, listener };
  } catch (error) {
    listener.stop();
    throw error;
  }
}
