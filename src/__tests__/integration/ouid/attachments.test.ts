import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-ouid-attachments-');
let ouid: OuidProcess | undefined;

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

test('a file the app was handed attaches from its bytes, though ouid cannot open the original', async () => {
  ouid = await startOuid(path.join(root, 'data'));
  const { connection } = ouid;
  const original = path.join(root, 'Screenshot 2026-12-14.png');
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  fs.writeFileSync(original, png);
  const bytes = new Uint8Array(fs.readFileSync(original));
  fs.chmodSync(original, 0o000);

  const saved = (await connection.invoke('task:save-attachment', [bytes, path.basename(original)])) as {
    success: boolean;
    path: string;
  };
  expect(saved.success).toBe(true);
  expect(path.basename(saved.path)).toMatch(/-Screenshot 2026-12-14\.png$/);
  expect(await connection.invoke('chat:attachment-preview', [saved.path])).toBe(
    `data:image/png;base64,${png.toString('base64')}`,
  );
  expect(await connection.invoke('chat:attachment-size', [saved.path])).toBe(png.length);

  fs.chmodSync(original, 0o644);
  expect(await connection.invoke('chat:attachment-preview', [original])).toBeNull();
  expect(await connection.invoke('chat:attachment-size', [original])).toBeNull();
}, 60_000);
