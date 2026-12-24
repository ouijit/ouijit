import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-ouid-plan-images-');
let ouid: OuidProcess | undefined;

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

test('a markdown panel is sent its file again when an image it shows is overwritten, and reads the new image', async () => {
  ouid = await startOuid(path.join(root, 'data'));
  const { connection } = ouid;
  const plan = path.join(root, 'plan.md');
  const image = path.join(root, 'shot.svg');
  const svg = (width: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10"/>`;
  fs.writeFileSync(plan, '![shot](shot.svg)');
  fs.writeFileSync(image, svg(10));
  let resent = 0;
  connection.onPush((channel, args) => {
    if (channel === 'plan:content-changed' && args[0] === plan) resent++;
  });

  expect(await connection.invoke('plan:watch', [plan])).toEqual({ success: true });
  expect(await connection.invoke('plan:read-image', [plan, 'shot.svg'])).toContain(
    Buffer.from(svg(10)).toString('base64'),
  );
  // fs.watch is armed a moment after it returns, so the image is written until the panel hears it.
  await expect
    .poll(
      () => {
        fs.writeFileSync(image, svg(40));
        return resent;
      },
      { timeout: 15_000, interval: 500 },
    )
    .toBeGreaterThan(0);
  expect(await connection.invoke('plan:read-image', [plan, 'shot.svg'])).toContain(
    Buffer.from(svg(40)).toString('base64'),
  );
}, 60_000);
