import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { startOuid, until } from '../harness/ouid';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('files the app shows', () => {
  test('a file the app was handed attaches from its bytes, though the server cannot open the original', async () => {
    const ouid = await startOuid();
    const original = path.join(ouid.world.root, 'Screenshot 2026-12-14.png');
    fs.writeFileSync(original, PNG);
    fs.chmodSync(original, 0o000);

    const saved = await ouid.call<{ success: boolean; path: string }>(
      'task:save-attachment',
      new Uint8Array(PNG),
      path.basename(original),
    );
    expect(saved.success).toBe(true);
    expect(path.basename(saved.path)).toMatch(/-Screenshot 2026-12-14\.png$/);
    expect(await ouid.call('chat:attachment-preview', saved.path)).toBe(
      `data:image/png;base64,${PNG.toString('base64')}`,
    );
    expect(await ouid.call('chat:attachment-size', saved.path)).toBe(PNG.length);

    fs.chmodSync(original, 0o644);
    expect(await ouid.call('chat:attachment-preview', original)).toBeNull();
    expect(await ouid.call('chat:attachment-size', original)).toBeNull();
  }, 60_000);

  test('a markdown panel is sent its file again when an image it shows is overwritten, and reads the new image', async () => {
    const ouid = await startOuid();
    const plan = path.join(ouid.world.root, 'plan.md');
    const image = path.join(ouid.world.root, 'shot.svg');
    const svg = (width: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10"/>`;
    fs.writeFileSync(plan, '![shot](shot.svg)');
    fs.writeFileSync(image, svg(10));
    let resent = 0;
    ouid.onPush((channel, args) => {
      if (channel === 'plan:content-changed' && args[0] === plan) resent++;
    });

    expect(await ouid.call('plan:watch', plan)).toEqual({ success: true });
    expect(await ouid.call('plan:read-image', plan, 'shot.svg')).toContain(Buffer.from(svg(10)).toString('base64'));
    // A file watch is armed a moment after it returns, so the image is written until the panel hears it.
    let lastWrite = 0;
    await until('the panel was sent its file again', () => {
      if (Date.now() - lastWrite > 500) {
        fs.writeFileSync(image, svg(40));
        lastWrite = Date.now();
      }
      return resent > 0;
    });
    expect(await ouid.call('plan:read-image', plan, 'shot.svg')).toContain(Buffer.from(svg(40)).toString('base64'));
  }, 60_000);
});
