import { afterAll } from 'vitest';

/**
 * Files in a vm pool share a process, so a timer one leaves running would fire
 * during the next. Each file's end with it, as they would with its own process.
 */
type Timer = ReturnType<typeof setTimeout>;

const left = new Set<Timer>();
const { setTimeout: startTimeout, setInterval: startInterval, clearTimeout: stop } = globalThis;

const tracked = <Start extends typeof setTimeout | typeof setInterval>(start: Start): Start =>
  Object.assign((...args: Parameters<typeof setTimeout>) => {
    const timer = start(...args);
    left.add(timer);
    return timer;
  }, start) as unknown as Start;

globalThis.setTimeout = tracked(startTimeout);
globalThis.setInterval = tracked(startInterval);

afterAll(() => {
  for (const timer of left) stop(timer);
});
