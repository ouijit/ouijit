import { describe, expect, test } from 'vitest';
import { addProject, startOuid } from '../harness/ouid';
import { openWindow, type OpHandler } from '../harness/window';
import { keepTags, opsOf, withoutWindow } from './board';

describe('ouijit tag', () => {
  test("asks the window for a terminal's tags, reports what it answers, and says so when no window answers", async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const window = openWindow(ouid);
    let instead: OpHandler = () => undefined;
    window.handle('tag', (op) => instead(op));
    keepTags(window);
    const spawn = async () => {
      const spawned = await ouid.call<{ success: boolean; ptyId: string }>('pty:spawn', {
        cwd: project,
        projectPath: project,
        cols: 80,
        rows: 24,
      });
      expect(spawned.success).toBe(true);
      return spawned.ptyId;
    };
    const a = await spawn();
    const b = await spawn();
    const tag = (...args: string[]) => ouid.run(['tag', ...args], { session: a });

    expect(await tag('get')).toEqual({ sessionId: a, tags: [] });
    expect(await tag('add', 'review')).toEqual({ sessionId: a, tags: ['review'] });
    expect(await tag('add', '  needs/design ')).toEqual({ sessionId: a, tags: ['review', 'needs/design'] });
    expect(await tag('add', 'Review')).toEqual({ sessionId: a, tags: ['review', 'needs/design'] });
    expect(await tag('add', 'review', b)).toEqual({ sessionId: b, tags: ['review'] });
    expect(await tag('list')).toEqual([
      {
        name: 'review',
        sessions: [expect.objectContaining({ sessionId: a }), expect.objectContaining({ sessionId: b })],
      },
      { name: 'needs/design', sessions: [expect.objectContaining({ sessionId: a })] },
    ]);
    expect(await tag('remove', 'needs/design')).toEqual({ sessionId: a, tags: ['review'] });
    expect(await tag('clear', b)).toEqual({ sessionId: b, tags: [] });
    expect(await tag('clear')).toEqual({ sessionId: a, tags: [] });

    expect(opsOf(window, 'tag')).toEqual([
      { action: 'get', ptyId: a },
      { action: 'add', ptyId: a, tag: 'review' },
      { action: 'add', ptyId: a, tag: 'needs/design' },
      { action: 'add', ptyId: a, tag: 'Review' },
      { action: 'add', ptyId: b, tag: 'review' },
      { action: 'list' },
      { action: 'remove', ptyId: a, tag: 'needs/design' },
      { action: 'clear', ptyId: b },
      { action: 'clear', ptyId: a },
    ]);

    const asked = window.ops.length;
    const gone = await ouid.cli(['tag', 'get', 'pty-gone'], { session: a });
    expect(gone.code).not.toBe(0);
    expect(gone.stderr).toMatch(/pty-gone not found/);
    const blank = await ouid.cli(['tag', 'add', '   '], { session: a });
    expect(blank.stderr).toMatch(/Missing tag/);
    expect(window.ops.length).toBe(asked);

    instead = (op) =>
      op.ptyId === b ? { ok: false, error: `Session ${b} has no terminal in this window` } : undefined;
    const refused = await ouid.cli(['tag', 'get', b], { session: a });
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain(`Session ${b} has no terminal in this window`);

    instead = (op) => (op.action === 'list' ? new Promise(() => undefined) : undefined);
    const started = Date.now();
    const silent = await ouid.cli(['tag', 'list'], { session: a });
    expect(silent.stderr).toMatch(/window did not respond/);
    expect(Date.now() - started).toBeGreaterThan(4000);

    const token = await ouid.tokenFor(a, true);
    await withoutWindow(ouid, async () => {
      const alone = await ouid.cli(['tag', 'get'], { session: a, token });
      expect(alone.code).not.toBe(0);
      expect(alone.stderr).toMatch(/window is not available/);
    });
  });
});
