import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-serve-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('update:serve', () => {
  test('serves the zip as a Squirrel.Mac feed on this computer, the build current at each request', async () => {
    const zip = path.join(dir, 'ouijit-darwin-arm64.zip');
    fs.writeFileSync(zip, 'first build');
    const server = spawn(process.execPath, [
      path.resolve(__dirname, '../../scripts/update-serve.mjs'),
      `--zip=${zip}`,
      '--port=0',
    ]);
    try {
      const feed = await new Promise<string>((resolve, reject) => {
        let out = '';
        server.stdout.on('data', (chunk) => {
          out += String(chunk);
          const match = /launchctl setenv OUIJIT_UPDATE_FEED (\S+)/.exec(out);
          if (match) resolve(match[1]);
        });
        server.once('exit', () => reject(new Error(out)));
      });
      expect(feed).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/feed$/);

      const update = (await (await fetch(feed)).json()) as { url: string; name: string };
      expect(update.name).toMatch(/^\d+\.\d+\.\d+(-[\w.]+)? test build \d{8}T\d{6}$/);
      expect(await (await fetch(update.url)).text()).toBe('first build');

      fs.writeFileSync(zip, 'second build');
      fs.utimesSync(zip, new Date(), new Date(Date.now() + 60_000));
      const next = (await (await fetch(feed)).json()) as { url: string };
      expect(next.url).not.toBe(update.url);
      expect(await (await fetch(next.url)).text()).toBe('second build');
      expect((await fetch(new URL('/elsewhere', feed))).status).toBe(404);
    } finally {
      server.kill('SIGTERM');
    }
  });
});
