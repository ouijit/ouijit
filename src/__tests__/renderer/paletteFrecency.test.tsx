import { afterEach, expect, test, vi } from 'vitest';
import { frecencyMap, recordVisit, reloadFrecencyIfUnread } from '../../utils/paletteFrecency';

afterEach(() => {
  vi.useRealTimers();
});

test('visits made while the stored history could not be read never overwrite it, and join it once it can', async () => {
  vi.useFakeTimers();
  const stored = { 'project:/a': { visitedAtMs: 1, visits: 5 } };
  const settings = window.api.globalSettings as unknown as {
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
  };
  settings.get.mockRejectedValueOnce(new Error('Lost the connection to ouid'));
  settings.set.mockClear();

  recordVisit('project:/a');
  await vi.advanceTimersByTimeAsync(5000);
  expect(settings.set).not.toHaveBeenCalled();

  settings.get.mockResolvedValueOnce(JSON.stringify(stored));
  reloadFrecencyIfUnread();
  expect((await frecencyMap())['project:/a'].visits).toBe(6);

  recordVisit('project:/b');
  await vi.advanceTimersByTimeAsync(5000);
  const written = JSON.parse(settings.set.mock.calls.at(-1)![1] as string);
  expect(written['project:/a'].visits).toBe(6);
  expect(written['project:/b'].visits).toBe(1);
});
