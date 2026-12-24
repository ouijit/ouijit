import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { spawnAgentProcess } from '../agents';
import { writeFakeExecutable } from './fakeExecutable';

const saved = process.env.OUIJIT_E2E;
afterEach(() => {
  if (saved === undefined) delete process.env.OUIJIT_E2E;
  else process.env.OUIJIT_E2E = saved;
});

test('a test run starts only stand-in agents under a temporary folder, directly or through a sandbox', async () => {
  process.env.OUIJIT_E2E = '1';
  expect(() => spawnAgentProcess('/bin/echo', [], os.tmpdir(), {})).toThrow(/stand-in is missing/);
  expect(() => spawnAgentProcess('/usr/bin/env', ['--', '/bin/echo'], os.tmpdir(), {})).toThrow(/stand-in is missing/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-stand-in-'));
  const stub = path.join(dir, 'claude');
  writeFakeExecutable(stub, '#!/bin/sh\nexit 0\n');
  const proc = spawnAgentProcess(stub, [], dir, {});
  await new Promise((resolve) => proc.once('exit', resolve));
  expect(proc.exitCode).toBe(0);
  fs.rmSync(dir, { recursive: true, force: true });
});
