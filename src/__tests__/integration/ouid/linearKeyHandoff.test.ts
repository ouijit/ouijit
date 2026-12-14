import Database from 'better-sqlite3';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { keychainStore, readCredential, storeCredentialsIn, writeCredential } from '../../../linear/credentials';
import { macKeychain } from '../../../linear/keychain';
import { handOverLinearKeys } from '../../../linear/keyHandoff';
import { shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-ouid-linear-key-');
const userData = path.join(root, 'data');
const project = path.join(root, 'project');
let ouid: OuidProcess | undefined;

/** Electron's `safeStorage` as the app has it: the ciphertexts an Electron ouid wrote. */
const safeStorage = {
  isEncryptionAvailable: () => true,
  decryptString(ciphertext: Buffer) {
    const text = ciphertext.toString('utf8');
    if (!text.startsWith('encrypted:')) throw new Error('not ours');
    return text.slice('encrypted:'.length);
  },
};
const encrypted = (apiKey: string) => Buffer.from(`encrypted:${apiKey}`).toString('base64');

function handOver(connection: OuidProcess['connection']) {
  return handOverLinearKeys((channel, args) => connection.invoke(channel, args) as never, safeStorage);
}

afterAll(async () => {
  if (ouid) await shutDown(ouid);
  const keychain = macKeychain('Ouijit');
  if (!keychain) return;
  storeCredentialsIn(keychainStore(keychain, userData));
  await writeCredential('');
  await writeCredential('', project);
});

describe.skipIf(process.platform !== 'darwin')('the Linear key an Electron ouid left behind', () => {
  test('moves into the Keychain once ouid can keep it, and only then leaves the database', async () => {
    ouid = await startOuid(userData);
    const db = new Database(path.join(userData, 'ouijit.db'));
    const insert = db.prepare('INSERT INTO global_settings (key, value) VALUES (?, ?)');
    insert.run('linear:credential', encrypted('lin_api_app'));
    insert.run(`linear:credential:${project}`, encrypted('lin_api_project'));
    insert.run('linear:credential:/elsewhere', Buffer.from('from another keychain').toString('base64'));
    db.close();

    // The test home has no keychain: ouid cannot keep the keys, so it keeps the rows and nothing asks.
    expect(await handOver(ouid.connection)).toBe(0);
    expect(await ouid.connection.invoke('linear:legacy-keys', [])).toHaveLength(3);

    await ouid.stop();
    // The Security framework finds the login keychain under HOME, which the test setup moved.
    const home = process.env.HOME!;
    fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
    fs.symlinkSync(path.join(os.userInfo().homedir, 'Library', 'Keychains'), path.join(home, 'Library', 'Keychains'));
    ouid = await startOuid(userData);

    expect(await handOver(ouid.connection)).toBe(2);
    expect(await ouid.connection.invoke('linear:legacy-keys', [])).toEqual([
      { key: 'linear:credential:/elsewhere', ciphertext: Buffer.from('from another keychain').toString('base64') },
    ]);
    expect(await handOver(ouid.connection)).toBe(0);

    storeCredentialsIn(keychainStore(macKeychain('Ouijit')!, userData));
    expect(await readCredential()).toEqual({ apiKey: 'lin_api_app', storage: 'keychain', source: 'app' });
    expect(await readCredential(project)).toMatchObject({ apiKey: 'lin_api_project', source: 'project' });

    // A key pasted since is not replaced by an older one handed over late.
    await ouid.connection.invoke('linear:set-credential', ['lin_api_pasted']);
    expect(await ouid.connection.invoke('linear:adopt-key', ['linear:credential', 'lin_api_stale'])).toEqual({
      adopted: true,
    });
    expect(await readCredential()).toMatchObject({ apiKey: 'lin_api_pasted' });
    expect(await ouid.connection.invoke('linear:adopt-key', ['projects:list', 'lin_api_x'])).toEqual({
      adopted: false,
    });
  });
});
