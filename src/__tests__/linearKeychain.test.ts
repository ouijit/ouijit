import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { keychainStore, readCredential, storeCredentialsIn, writeCredential } from '../linear/credentials';
import { macKeychain } from '../linear/keychain';

const service = `Ouijit test ${process.pid}`;
const release = '/Users/someone/Library/Application Support/Ouijit';
const dev = '/Users/someone/Library/Application Support/Ouijit Dev/abc';
const project = '/Users/someone/code/app';

afterAll(async () => {
  const keychain = macKeychain(service);
  if (!keychain) return;
  for (const userData of [release, dev]) {
    storeCredentialsIn(keychainStore(keychain, userData));
    await writeCredential('');
    await writeCredential('', project);
  }
});

describe.skipIf(process.platform !== 'darwin')('the Linear key in the macOS Keychain', () => {
  test('is kept apart per user-data directory, replaced, and cleared', async () => {
    const keychain = macKeychain(service)!;

    // The Security framework finds the login keychain under HOME, which the test setup moved.
    const home = process.env.HOME!;
    fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
    fs.symlinkSync(path.join(os.userInfo().homedir, 'Library', 'Keychains'), path.join(home, 'Library', 'Keychains'));
    storeCredentialsIn(keychainStore(keychain, release));

    expect(await writeCredential('lin_api_release')).toEqual({ success: true });
    expect(await writeCredential('lin_api_release_project', project)).toEqual({ success: true });
    expect(await writeCredential('lin_api_release_2')).toEqual({ success: true });

    storeCredentialsIn(keychainStore(keychain, dev));
    expect(await readCredential()).toBeNull();
    await writeCredential('lin_api_dev');

    storeCredentialsIn(keychainStore(keychain, release));
    expect(await readCredential()).toEqual({ apiKey: 'lin_api_release_2', storage: 'keychain', source: 'app' });
    expect(await readCredential(project)).toMatchObject({ apiKey: 'lin_api_release_project', source: 'project' });

    await writeCredential('', project);
    expect(await readCredential(project)).toMatchObject({ apiKey: 'lin_api_release_2', source: 'app' });
  });
});
