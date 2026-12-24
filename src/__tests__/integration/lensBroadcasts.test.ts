/**
 * A lens list changing is told, not reached for: every picker holds its own copy
 * of `lens:list`, and a rename is not a separate announcement because a lens is
 * keyed by id and its name looked up fresh.
 *
 * Nothing is stubbed. The handlers, the helpers that register them and the
 * store they write to are real, so what this pins is that a lens is saved and
 * the renderer told — not that two fakes were called.
 */

import { describe, test, expect, beforeEach } from 'vitest';
import { _resetCacheForTesting } from '../../db';
import { registerDiffPanelHandlers } from '../../ipc/handlers/diffPanel';
import { _resetIpcForTesting, invoke, onPush, typedPush } from '../../ipc/helpers';
import { setLensAnnouncer } from '../../lens/announce';
import type { LensInput, LensSummary } from '../../lens/config';
import { worktreeSubjectKey } from '../../lens/subjectKeys';

const PROJECT = '/work/alpha';

const sent: Array<[string, unknown[]]> = [];
function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  return invoke(channel, args) as Promise<T>;
}

describe('what a lens change tells the renderer', () => {
  beforeEach(() => {
    _resetCacheForTesting();
    _resetIpcForTesting();
    onPush((channel, args) => sent.push([channel, args]));
    sent.length = 0;
    registerDiffPanelHandlers();
    // The one wire `registerIpcHandlers` does that registering a handler does
    // not: writing a lens announces itself from `src/lens`, not from a handler.
    setLensAnnouncer((change) => typedPush('lens:changed', change));
  });

  test('the list is broadcast whichever way it changed, and says which project', async () => {
    const made = await call<LensSummary>('lens:save', PROJECT, {
      name: 'Narrative',
      instruction: 'group by story',
    } satisfies LensInput);
    await call('lens:save', PROJECT, { id: made.id, name: 'Narrative v2', instruction: 'group by story' });
    expect((await call<LensSummary[]>('lens:list', PROJECT)).map((lens) => lens.name)).toEqual(['Narrative v2']);

    await call('lens:delete', PROJECT, made.id);
    // A delete would otherwise say nothing at all, which is how a picker ends
    // up offering a lens the project has dropped.
    expect(await call<LensSummary[]>('lens:list', PROJECT)).toEqual([]);

    expect(sent).toEqual([
      ['lens:list-changed', [PROJECT]],
      ['lens:list-changed', [PROJECT]],
      ['lens:list-changed', [PROJECT]],
    ]);
  });

  /**
   * One channel for every kind of diff, naming the subject the way the renderer
   * names it: a pane matches the payload against the key it built itself, so a
   * push that named a worktree any other way would never reach it.
   */
  test('a finished run says which diff it was over, however it finished', async () => {
    // No such lens, so nothing is spawned — the announcement is in the `finally`
    // either way, which is what a pane reloaded mid-run has left to clear it.
    await call('diff-lens:run', { projectPath: PROJECT, worktreePath: '/work/alpha/wt', base: null }, 'gone');

    expect(sent).toEqual([
      ['lens:changed', [{ projectPath: PROJECT, subjectKey: worktreeSubjectKey('/work/alpha/wt', null) }]],
    ]);
  });
});
