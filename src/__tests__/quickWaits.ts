import { vi } from 'vitest';

const INTERVAL = 5;
// Vitest's one second is too short for a process that macOS checks first, or that several test runs compete with.
const TIMEOUT = 5000;

const { waitFor, waitUntil } = vi;
const options = (given?: number | { timeout?: number; interval?: number }) => ({
  interval: INTERVAL,
  timeout: TIMEOUT,
  ...(typeof given === 'number' ? { timeout: given } : given),
});

/** Vitest looks again every 50ms, which over a few hundred waits is most of what some files take. */
vi.waitFor = (callback, given) => waitFor(callback, options(given));
vi.waitUntil = (callback, given) => waitUntil(callback, options(given));
