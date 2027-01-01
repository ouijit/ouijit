import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-serve-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A Mac build's zip, down to a helper app whose own version is not the build's. */
function zipBuild(zip: string, version: string) {
  const root = fs.mkdtempSync(path.join(dir, 'build-'));
  const plist = (app: string, value: string) => {
    fs.mkdirSync(path.join(root, app, 'Contents'), { recursive: true });
    fs.writeFileSync(
      path.join(root, app, 'Contents', 'Info.plist'),
      `<plist version="1.0"><dict>\n  <key>CFBundleShortVersionString</key>\n  <string>${value}</string>\n</dict></plist>`,
    );
  };
  plist('Ouijit.app/Contents/Frameworks/Ouijit Helper.app', '0.0.1');
  plist('Ouijit.app', version);
  fs.rmSync(zip, { force: true });
  execFileSync('python3', ['-m', 'zipfile', '-c', zip, 'Ouijit.app'], { cwd: root });
  return fs.readFileSync(zip);
}

describe('update:serve', () => {
  test('serves the zip as a Squirrel.Mac feed on this computer, the build current at each request', async () => {
    const zip = path.join(dir, 'ouijit-darwin-arm64.zip');
    const first = zipBuild(zip, '9.8.7-beta.1');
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
      expect(update.name).toMatch(/^9\.8\.7-beta\.1 test build \d{8}T\d{6}$/);
      expect(Buffer.from(await (await fetch(update.url)).arrayBuffer()).equals(first)).toBe(true);

      const second = zipBuild(zip, '9.8.8');
      fs.utimesSync(zip, new Date(), new Date(Date.now() + 60_000));
      const next = (await (await fetch(feed)).json()) as { url: string; name: string };
      expect(next.name).toMatch(/^9\.8\.8 test build /);
      expect(next.url).not.toBe(update.url);
      expect(Buffer.from(await (await fetch(next.url)).arrayBuffer()).equals(second)).toBe(true);

      fs.writeFileSync(zip, 'half a build');
      expect((await fetch(feed)).status).toBe(500);
      expect((await fetch(new URL('/elsewhere', feed))).status).toBe(404);
    } finally {
      server.kill('SIGTERM');
    }
  });
});
