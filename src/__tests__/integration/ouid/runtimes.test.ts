import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { nonoFor } from '../../../ouid/runtimes';
import { setUserDataPath } from '../../../paths';
import { tmpDir } from './ouidProcess';

// nono's GitHub releases, stood in for by a server publishing one archive and the SHA256SUMS.txt beside it.
const root = tmpDir('ouijit-runtimes-');
const files = new Map<string, Buffer>();
const releases = http.createServer((req, res) => {
  const body = files.get(String(req.url));
  res.statusCode = body ? 200 : 404;
  res.end(body ?? '');
});

function publish(version: string, archive: Buffer, sum: string): void {
  const name = `nono-v${version}-x86_64-unknown-linux-musl.tar.gz`;
  files.set(`/v${version}/${name}`, archive);
  files.set(`/v${version}/SHA256SUMS.txt`, Buffer.from(`${sum}  ${name}\n`));
}

beforeAll(async () => {
  setUserDataPath(path.join(root, 'data'));
  await new Promise<void>((resolve) => releases.listen(0, '127.0.0.1', resolve));
  process.env.OUIJIT_NONO_RELEASES = `http://127.0.0.1:${(releases.address() as AddressInfo).port}`;
});

afterAll(() => {
  delete process.env.OUIJIT_NONO_RELEASES;
  releases.close();
});

test('nono for another machine is used only when its archive matches the checksum its release publishes', async () => {
  const staging = path.join(root, 'staging');
  fs.mkdirSync(staging);
  fs.writeFileSync(path.join(staging, 'nono'), '#!/bin/sh\necho nono 9.9.9\n', { mode: 0o755 });
  const archive = execFileSync('tar', ['-czf', '-', '-C', staging, 'nono']);
  const target = { os: 'linux', arch: 'x64', musl: true } as const;

  publish('9.9.8', archive, createHash('sha256').update('something else').digest('hex'));
  await expect(nonoFor(target, '9.9.8')).rejects.toThrow(/failed its checksum/);
  await expect(nonoFor(target, '9.9.7')).rejects.toThrow();

  publish('9.9.9', archive, createHash('sha256').update(archive).digest('hex'));
  const binary = await nonoFor(target, '9.9.9');
  expect(fs.readFileSync(binary, 'utf8')).toContain('nono 9.9.9');

  await expect(nonoFor({ os: 'linux', arch: 'arm64', musl: true }, '9.9.9')).rejects.toThrow(/no build/);
});
