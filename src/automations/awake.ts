/**
 * Time the machine has been awake. Node's clocks, timers included, run on
 * through sleep on macOS (libuv reads mach_continuous_time), and ouid has no
 * powerMonitor, so sleep shows only as a beat arriving long after the last.
 */

const BEAT_MS = 5_000;
/** A gap between beats longer than this was sleep, not a busy loop. */
const SLEPT_MS = 30_000;
/**
 * Awake this long without a gap before work starts. A dark wake (Power Nap,
 * a lid-closed maintenance wake) sleeps again well within it.
 */
export const SETTLE_MS = 90_000;

let clock = () => Date.now();
let last = clock();
let awake = 0;
let awakeSince = last - SETTLE_MS;
let sleeps = 0;
let wasSettled = true;
let justSettled = false;
let timer: NodeJS.Timeout | null = null;
const listeners = new Set<() => void>();
const settledListeners = new Set<() => void>();

function beat(): void {
  const now = clock();
  const gap = now - last;
  last = now;
  if (gap > SLEPT_MS || gap < 0) {
    sleeps++;
    awakeSince = now;
  } else awake += gap;
  const settledNow = last - awakeSince >= SETTLE_MS;
  if (settledNow && !wasSettled) justSettled = true;
  wasSettled = settledNow;
}

function tick(): void {
  beat();
  for (const listener of listeners) listener();
  if (!justSettled) return;
  justSettled = false;
  for (const listener of settledListeners) listener();
}

/** Milliseconds awake, on a clock that stops while the machine sleeps. */
export function awakeNow(): number {
  beat();
  return awake;
}

/** How many sleeps it has seen, so a caller can tell whether one fell in between. */
export function sleepCount(): number {
  beat();
  return sleeps;
}

/** Awake long enough since the last sleep that it isn't a dark wake. */
export function settled(): boolean {
  beat();
  return wasSettled;
}

export function onBeat(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function onSettled(listener: () => void): () => void {
  settledListeners.add(listener);
  return () => settledListeners.delete(listener);
}

export function startAwakeClock(): void {
  if (timer) return;
  timer = setInterval(tick, BEAT_MS);
  timer.unref?.();
}

export function _setClockForTesting(now: () => number): { beat: () => void } {
  clock = now;
  last = now();
  awake = 0;
  awakeSince = last - SETTLE_MS;
  sleeps = 0;
  wasSettled = true;
  justSettled = false;
  return { beat: tick };
}
