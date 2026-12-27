import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { createDrivers } from '../../agents';
import { CHAT_AGENT_IDS, NAMED_AGENT_IDS, NAMED_AGENTS } from '../../agents/registry';
import { installWrapper } from '../../hookServer';
import { getWrapperBinDir } from '../../paths';
import { AGENT_LOGINS } from '../agentGuard';
import { cassettePath } from './chat/cassette';

test('every agent in the registry has the parts that are its own', () => {
  const drivers = createDrivers({ name: 'test', title: 'Test', instructionsTag: 'test', dataDir: os.tmpdir });
  installWrapper();

  const missing = CHAT_AGENT_IDS.filter((id) => drivers[id]?.id !== id).map((id) => `${id}: a driver`);
  for (const id of NAMED_AGENT_IDS) {
    const wrapper = path.join(getWrapperBinDir(), NAMED_AGENTS[id].command);
    if (!fs.existsSync(wrapper)) missing.push(`${id}: a terminal wrapper`);
    if (!fs.existsSync(cassettePath(id))) missing.push(`${id}: a recorded chat`);
    if (!(id in AGENT_LOGINS)) missing.push(`${id}: the login a recording links in`);
  }
  expect(missing).toEqual([]);
});
