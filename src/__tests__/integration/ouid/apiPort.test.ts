import * as net from 'node:net';
import * as path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-ouid-api-port-');
let ouid: OuidProcess | undefined;
let squatter: net.Server | undefined;

afterAll(async () => {
  if (ouid) await shutDown(ouid);
  squatter?.close();
});

const apiPort = async (running: OuidProcess) =>
  Number(new URL(((await running.connection.invoke('e2e:api', [])) as { url: string }).url).port);

test('ouid starts again on the port it had, or on another when something else took it meanwhile', async () => {
  const userData = path.join(root, 'data');
  ouid = await startOuid(userData);
  const first = await apiPort(ouid);
  await ouid.stop();

  ouid = await startOuid(userData);
  expect(await apiPort(ouid)).toBe(first);
  await ouid.stop();

  squatter = net.createServer();
  await new Promise<void>((resolve) => squatter!.listen(first, '127.0.0.1', resolve));
  ouid = await startOuid(userData);
  const moved = await apiPort(ouid);
  expect(moved).not.toBe(first);
  expect(moved).toBeGreaterThan(0);
}, 60_000);
