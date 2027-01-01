#!/usr/bin/env node
// Usage: node scripts/update-serve.mjs [--zip=<path>] [--port=<n>] [--stop]
//
// Serves the Mac zip `npm run make` made as a Squirrel.Mac feed on this
// computer, for an installed Ouijit to update to through Check for Updates…
// It reads the zip at each request, so a fresh `npm run make` needs no restart.
// --stop ends a server this script started in the background.

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';

const arg = (name) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const DEFAULT_PORT = 47613;
const port = Number(arg('port') ?? DEFAULT_PORT);
const pidFile = path.join(os.tmpdir(), `ouijit-update-feed-${port}.pid`);

if (process.argv.includes('--stop')) {
  try {
    process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGTERM');
    console.log('update feed stopped');
  } catch {
    console.log('no update feed running');
  }
  fs.rmSync(pidFile, { force: true });
  process.exit(0);
}

function zipPath() {
  const given = arg('zip');
  if (given) return path.resolve(given);
  const dir = path.join('out', 'make', 'zip', 'darwin', process.arch);
  const zip = fs.existsSync(dir) && fs.readdirSync(dir).find((name) => name.endsWith('.zip'));
  if (!zip) throw new Error(`no zip in ${dir}; run npm run make`);
  return path.resolve(dir, zip);
}

function versionOf(zip) {
  const unzip = (...args) => execFileSync('unzip', args, { encoding: 'utf8' });
  // unzip's * matches across folders, so the helper apps' plists are listed too.
  const plist = unzip('-Z1', zip, '*.app/Contents/Info.plist')
    .split('\n')
    .find((name) => /^[^/]+\.app\/Contents\/Info\.plist$/.test(name));
  const version =
    plist && /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(unzip('-p', zip, plist))?.[1];
  if (!version) throw new Error(`no app version in ${zip}`);
  return version;
}

versionOf(zipPath());

const server = http.createServer((request, response) => {
  const zip = zipPath();
  const built = fs.statSync(zip).mtime;
  const stamp = built.toISOString().replace(/[-:]/g, '').slice(0, 15);
  const base = `http://127.0.0.1:${server.address().port}`;
  const url = new URL(request.url, base);
  console.log(`${request.method} ${url.pathname}`);
  if (url.pathname === '/feed') {
    let version;
    try {
      version = versionOf(zip);
    } catch (error) {
      console.error(error.message);
      response.writeHead(500).end();
      return;
    }
    // Squirrel.Mac takes a 200 with JSON as an update to install, whatever its version.
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(
      JSON.stringify({
        url: `${base}/${path.basename(zip)}?build=${stamp}`,
        name: `${version} test build ${stamp}`,
        notes: `Built ${built.toLocaleString()} from ${zip}`,
        pub_date: built.toISOString(),
      }),
    );
    return;
  }
  if (url.pathname === `/${path.basename(zip)}`) {
    // One read, so the length said and the bytes sent come from the same build.
    const body = fs.readFileSync(zip);
    response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': body.length });
    response.end(body);
    return;
  }
  response.writeHead(404).end();
});

server.listen(port, '127.0.0.1', () => {
  fs.writeFileSync(pidFile, String(process.pid));
  const feed = `http://127.0.0.1:${server.address().port}/feed`;
  console.log(`Serving ${zipPath()} at ${feed}`);
  console.log('To have the installed Ouijit update from it, run once, then pick Check for Updates… in Ouijit:');
  console.log(`  launchctl setenv OUIJIT_UPDATE_FEED ${feed}`);
  console.log('To go back to released updates:');
  console.log('  launchctl unsetenv OUIJIT_UPDATE_FEED');
});
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    fs.rmSync(pidFile, { force: true });
    process.exit(0);
  });
}
