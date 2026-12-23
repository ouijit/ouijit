/**
 * The directory a local ouid installs from, and a remote one is made from:
 * ouid.cjs, the `ouijit` command and its blob, the native modules, holder and
 * nono, and on macOS `Ouijit Server.app`, a background-only bundle whose
 * executable is Node.
 *
 * Usage: node scripts/build-ouid-payload.mjs <dest> [--arch=arm64|x64] [--sign=<identity>]
 *        node scripts/build-ouid-payload.mjs --cli   (the `ouijit` command alone, into resources/bin)
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nightly } from '../buildIdentity.mts';
import { buildHolder } from './build-holder.mjs';
import { buildOuid } from './build-ouid.mjs';
import { makeCliBlob, makeCliExecutable } from '../src/ouid/cliExecutable.mjs';
import nodeRuntime from '../src/ouid/nodeRuntime.json' with { type: 'json' };

const repo = path.resolve(import.meta.dirname, '..');

export const NODE_VERSION = nodeRuntime.version;
const NODE_SHA256 = {
  'darwin-arm64': '61130f394c1630d211dd50aecc4353d379480f36d3ac913cd85dbba1aed585c6',
  'darwin-x64': '58e99022c2ff89395576cc7fd4d98cea24bb68081475d5f88b801ee8729fb026',
  'linux-arm64': '013b59cfd2819703a6f4a14ab891fc46fc2a4e3f5bcd92de3fb4929b43e35b30',
  'linux-x64': 'b294a556e639d64338823920e5866c21c02741742d2e1529ee1a225c1ec9252a',
};

export const SERVER_APP = 'Ouijit Server.app';
export const SERVER_EXECUTABLE = 'Ouijit Server';
export const SERVER_HOLDER = 'ouijit-holder';

// src/appIdentity.ts's OUID_ID, which ouid's launchd labels start with.
const OUID_ID = nightly ? 'com.ouijit.nightly.ouid' : 'com.ouijit.ouid';

function cacheRoot() {
  const base =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Caches')
      : (process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'));
  return path.join(base, 'ouijit-build');
}

/** Node's official build for the target, checked against the pinned sha256, kept between builds. */
export async function fetchNode(platform, arch) {
  const flavor = `${platform}-${arch}`;
  const expected = NODE_SHA256[flavor];
  if (!expected) throw new Error(`No Node pinned for ${flavor}`);
  const dir = path.join(cacheRoot(), `node-v${NODE_VERSION}-${flavor}`);
  const binary = path.join(dir, 'bin', 'node');
  if (fs.existsSync(binary)) return binary;
  const url = `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-${flavor}.tar.gz`;
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(archive).digest('hex') !== expected) throw new Error(`${url} failed its checksum`);
  const partial = `${dir}.${process.pid}.partial`;
  fs.rmSync(partial, { recursive: true, force: true });
  fs.mkdirSync(partial, { recursive: true });
  execFileSync(
    'tar',
    ['-xzf', '-', '-C', partial, '--strip-components=1', `node-v${NODE_VERSION}-${flavor}/bin/node`],
    {
      input: archive,
      maxBuffer: 512 * 1024 * 1024,
    },
  );
  // Another process may have unpacked the same Node meanwhile.
  if (fs.existsSync(binary)) {
    fs.rmSync(partial, { recursive: true, force: true });
  } else {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(partial, dir);
  }
  return binary;
}

function serverInfo({ bundleId, version }) {
  const entries = {
    CFBundleIdentifier: bundleId,
    CFBundleExecutable: SERVER_EXECUTABLE,
    CFBundleName: 'Ouijit Server',
    CFBundleDisplayName: 'Ouijit Server',
    CFBundlePackageType: 'APPL',
    CFBundleIconFile: 'icon',
    CFBundleVersion: version,
    CFBundleShortVersionString: version.split('+')[0],
    LSBackgroundOnly: true,
    LSMinimumSystemVersion: '11.0',
    NSMicrophoneUsageDescription: 'Allows programs run in Ouijit terminals to use the microphone.',
    NSCameraUsageDescription: 'Allows programs run in Ouijit terminals to use the camera.',
  };
  const value = (v) => (typeof v === 'boolean' ? `<${v}/>` : `<string>${v}</string>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    ...Object.entries(entries).map(([key, v]) => `  <key>${key}</key>${value(v)}`),
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function isMachO(file) {
  const fd = fs.openSync(file, 'r');
  const magic = Buffer.alloc(4);
  fs.readSync(fd, magic, 0, 4, 0);
  fs.closeSync(fd);
  return ['cffaedfe', 'cefaedfe', 'cafebabe', 'feedfacf', 'feedface'].includes(magic.toString('hex'));
}

function machOFiles(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => !file.includes(`/${SERVER_APP}/`) && isMachO(file));
}

export const SERVER_ENTITLEMENTS = path.join(repo, 'entitlements.ouid.plist');
export const CLI_ENTITLEMENTS = path.join(repo, 'entitlements.cli.plist');

/**
 * The `ouijit` command for `platform`-`arch` as one executable, `bin/ouijit`,
 * and the blob it was made from, `bin/ouijit.blob`, which ouid puts into the
 * Node of any other machine it installs on. Kept while the CLI is unchanged.
 */
export async function buildCliExecutable(bin, platform = process.platform, arch = process.arch) {
  execFileSync(process.execPath, [path.join(repo, 'scripts', 'build-cli.mjs')], { cwd: repo, stdio: 'ignore' });
  const script = path.join(repo, 'dist-cli', 'ouijit.js');
  const executable = path.join(bin, 'ouijit');
  const blob = path.join(bin, 'ouijit.blob');
  const made = `${platform}-${arch} ${createHash('sha256').update(fs.readFileSync(script)).digest('hex')}`;
  const stamp = path.join(bin, '.ouijit-made');
  if (
    fs.existsSync(executable) &&
    fs.existsSync(blob) &&
    fs.existsSync(stamp) &&
    fs.readFileSync(stamp, 'utf8') === made
  )
    return;
  fs.mkdirSync(bin, { recursive: true });
  makeCliBlob(await fetchNode(process.platform, process.arch), script, blob);
  await makeCliExecutable(await fetchNode(platform, arch), blob, executable, platform);
  fs.writeFileSync(stamp, made);
}

function bundleIdOf(app) {
  return JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents', 'Info.plist')], {
      encoding: 'utf8',
    }),
  ).CFBundleIdentifier;
}

/**
 * Signs everything in the payload that macOS checks, inside out, with the
 * hardened runtime. The native modules and Node share a team, so Node needs no
 * exception to load them.
 */
export function signPayload(dest, identity) {
  const sign = (target, extra = []) =>
    execFileSync('codesign', ['--force', '--options', 'runtime', '--timestamp', '--sign', identity, ...extra, target], {
      stdio: 'inherit',
    });
  const cli = path.join(dest, 'bin', 'ouijit');
  for (const file of machOFiles(dest)) sign(file, file === cli ? ['--entitlements', CLI_ENTITLEMENTS] : []);
  const app = path.join(dest, SERVER_APP);
  if (!fs.existsSync(app)) return;
  // The holder answers for its terminals' programs itself: signed as the bundle, macOS takes it for Ouijit Server.app.
  sign(path.join(app, 'Contents', 'MacOS', SERVER_HOLDER), [
    '--identifier',
    bundleIdOf(app),
    '--entitlements',
    SERVER_ENTITLEMENTS,
  ]);
  sign(app, ['--entitlements', SERVER_ENTITLEMENTS]);
}

export async function buildOuidPayload(dest, options = {}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const version = options.version ?? JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
  const staged = (...segments) => {
    const file = options.staging && path.join(options.staging, ...segments);
    return file && fs.existsSync(file) ? file : null;
  };
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });

  await buildOuid(path.join(dest, 'ouid.cjs'));

  const modules = path.join(dest, 'node_modules');
  for (const mod of ['koffi', `@koromix/koffi-${platform}-${arch}`, 'postject']) {
    fs.cpSync(staged('node_modules', mod) ?? path.join(repo, 'node_modules', mod), path.join(modules, mod), {
      recursive: true,
    });
  }
  const sqlite = staged('node_modules', 'better-sqlite3') ?? path.join(repo, 'node_modules', 'better-sqlite3');
  for (const part of ['package.json', 'lib', 'prebuilds']) {
    fs.cpSync(path.join(sqlite, part), path.join(modules, 'better-sqlite3', part), {
      recursive: true,
      filter: (file) => !path.basename(file).startsWith('win32-'),
    });
  }

  const bin = path.join(dest, 'bin');
  fs.mkdirSync(bin);
  await buildCliExecutable(bin, platform, arch);
  fs.rmSync(path.join(bin, '.ouijit-made'));
  const holder = path.join(bin, 'ouijit-holder');
  const stagedHolder = staged('bin', 'ouijit-holder');
  if (stagedHolder) fs.copyFileSync(stagedHolder, holder);
  else if (platform === process.platform) buildHolder(holder, { force: true });
  else throw new Error(`No ouijit-holder staged for ${platform}-${arch}`);
  fs.chmodSync(holder, 0o755);
  if (process.env.OUIJIT_REMOTE_HOLDERS)
    fs.cpSync(process.env.OUIJIT_REMOTE_HOLDERS, path.join(bin, 'remote'), { recursive: true });
  const nono = staged('bin', 'nono') ?? path.join(repo, 'resources', 'bin', 'nono');
  if (fs.existsSync(nono)) {
    fs.copyFileSync(nono, path.join(bin, 'nono'));
    fs.chmodSync(path.join(bin, 'nono'), 0o755);
  }
  const packs = staged('share', 'nono') ?? path.join(repo, 'resources', 'share', 'nono');
  if (fs.existsSync(packs)) fs.cpSync(packs, path.join(dest, 'share', 'nono'), { recursive: true });

  if (platform === 'darwin') {
    const contents = path.join(dest, SERVER_APP, 'Contents');
    fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
    fs.writeFileSync(
      path.join(contents, 'Info.plist'),
      serverInfo({ bundleId: options.bundleId ?? OUID_ID, version }),
    );
    const executable = path.join(contents, 'MacOS', SERVER_EXECUTABLE);
    fs.copyFileSync(await fetchNode(platform, arch), executable);
    fs.chmodSync(executable, 0o755);
    fs.copyFileSync(holder, path.join(contents, 'MacOS', SERVER_HOLDER));
    fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
    fs.copyFileSync(
      path.join(repo, 'src', 'assets', nightly ? 'icons-nightly' : 'icons', 'icon.icns'),
      path.join(contents, 'Resources', 'icon.icns'),
    );
    if (options.sign) signPayload(dest, options.sign);
    // An unsigned arm64 binary does not run, and Node's own signature does not cover the bundle around it.
    else {
      const bundleId = options.bundleId ?? OUID_ID;
      execFileSync('codesign', [
        '--force',
        '--sign',
        '-',
        '--entitlements',
        SERVER_ENTITLEMENTS,
        '--identifier',
        bundleId,
        path.join(contents, 'MacOS', SERVER_HOLDER),
      ]);
      execFileSync('codesign', [
        '--force',
        '--sign',
        '-',
        '--entitlements',
        SERVER_ENTITLEMENTS,
        path.join(dest, SERVER_APP),
      ]);
    }
  } else {
    fs.mkdirSync(path.join(dest, 'node', 'bin'), { recursive: true });
    fs.copyFileSync(await fetchNode(platform, arch), path.join(dest, 'node', 'bin', 'node'));
    fs.chmodSync(path.join(dest, 'node', 'bin', 'node'), 0o755);
  }
  return dest;
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes('--cli')) {
  await buildCliExecutable(path.join(repo, 'resources', 'bin'));
} else if (import.meta.url === `file://${process.argv[1]}`) {
  const dest = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
  if (!dest) throw new Error('Usage: build-ouid-payload.mjs <dest> [--arch=…] [--sign=<identity>]');
  const flag = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  console.log(`Built ${await buildOuidPayload(path.resolve(dest), { arch: flag('arch'), sign: flag('sign') })}`);
}
