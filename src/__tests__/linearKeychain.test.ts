import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { keychainStore, readCredential, storeCredentialsIn, writeCredential } from '../linear/credentials';
import { macKeychain } from '../linear/keychain';
import { linuxSecretService } from '../linear/secretService';

const service = `Ouijit test ${process.pid}`;
const release = '/Users/someone/Library/Application Support/Ouijit';
const dev = '/Users/someone/Library/Application Support/Ouijit Dev/abc';
const project = '/Users/someone/code/app';

const keychain = macKeychain(service) ?? linuxSecretService(service);

afterAll(async () => {
  if (!keychain) return;
  for (const userData of [release, dev]) {
    storeCredentialsIn(keychainStore(keychain, userData));
    await writeCredential('');
    await writeCredential('', project);
  }
});

// CI starts a Secret Service for this, so there a missing one is a failure rather than a skip.
describe.skipIf(!keychain && !process.env.CI)('the Linear key in the macOS Keychain or the Secret Service', () => {
  test('is kept apart per user-data directory, replaced, and cleared', async () => {
    if (!keychain) throw new Error('No keychain or Secret Service to test against');
    if (process.platform === 'darwin') {
      // The Security framework finds the login keychain under HOME, which the test setup moved.
      const home = process.env.HOME!;
      fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
      fs.symlinkSync(path.join(os.userInfo().homedir, 'Library', 'Keychains'), path.join(home, 'Library', 'Keychains'));
    }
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
