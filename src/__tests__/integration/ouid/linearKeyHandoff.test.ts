import Database from 'better-sqlite3';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { _resetCacheForTesting, getGlobalSetting, setGlobalSetting } from '../../../db';
import { hasPushListeners, onPush } from '../../../ipc/helpers';
import { relayLinearThrough, type FetchLike } from '../../../linear/client';
import {
  adoptLegacyCredential,
  hasLegacyCredentials,
  invalidateCredentialCache,
  keptByAppStore,
  keychainStore,
  legacyCredentials,
  readCredential,
  resolveViewer,
  storeCredentialsIn,
  writeCredential,
} from '../../../linear/credentials';
import { macKeychain } from '../../../linear/keychain';
import { answerLinearRelay, handOverLinearKeys } from '../../../linear/keyHandoff';
import { linuxSecretService, type SecretServiceCalls } from '../../../linear/secretService';
import { answerRelay, relayedFetch, type RelayRequest } from '../../../ouid/linearRelay';
import { viewerResponse } from '../linearResponses';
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
  test('moves into the Keychain once ouid can keep it, leaving the row for the app before ouid to go back to', async () => {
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

    // Back in the app before ouid, a new key is pasted; it comes over on the next launch after.
    const stable = new Database(path.join(userData, 'ouijit.db'));
    expect(stable.prepare('SELECT value FROM global_settings WHERE key = ?').pluck().get('linear:credential')).toBe(
      encrypted('lin_api_app'),
    );
    stable
      .prepare('UPDATE global_settings SET value = ? WHERE key = ?')
      .run(encrypted('lin_api_newer'), 'linear:credential');
    stable.close();
    expect(await handOver(ouid.connection)).toBe(1);
    expect(await readCredential()).toMatchObject({ apiKey: 'lin_api_newer' });

    // Cleared here, it is cleared for both.
    await ouid.connection.invoke('linear:set-credential', ['']);
    expect(await readCredential()).toBeNull();
    expect(await handOver(ouid.connection)).toBe(0);
    const after = new Database(path.join(userData, 'ouijit.db'));
    expect(
      after.prepare('SELECT value FROM global_settings WHERE key = ?').pluck().get('linear:credential'),
    ).toBeUndefined();
    after.close();
  });
});

/**
 * libsecret over D-Bus as it behaves: no daemon on the bus fails every call,
 * and a locked collection is reported rather than unlocked.
 */
function fakeSecretService() {
  const items = new Map<string, string>();
  const id = (attributes: Record<string, string>) => JSON.stringify(Object.entries(attributes).sort());
  const state = { running: false, locked: true };
  const calls: SecretServiceCalls = {
    defaultCollectionUnlocked() {
      if (!state.running) throw new Error('The name org.freedesktop.secrets was not provided by any .service files');
      return !state.locked;
    },
    lookup: (attributes) => items.get(id(attributes)) ?? null,
    store: (_label, attributes, secret) => void items.set(id(attributes), secret),
    clear: (attributes) => void items.delete(id(attributes)),
  };
  return { state, calls };
}

describe('the Linear key an Electron ouid left behind, on Linux', () => {
  test('stays with the app while the Secret Service cannot keep it, and moves there once it can', async () => {
    _resetCacheForTesting();
    const linuxUserData = '/home/someone/.ouijit/data';
    await setGlobalSetting('linear:credential', encrypted('lin_api_app'));
    await setGlobalSetting(`linear:credential:${project}`, encrypted('lin_api_project'));
    await setGlobalSetting('linear:credential:/elsewhere', Buffer.from('from another keychain').toString('base64'));

    const invoke = ((channel: string, args: unknown[]) => {
      if (channel === 'linear:legacy-keys') return legacyCredentials();
      if (channel === 'linear:adopt-key') return adoptLegacyCredential(args[0] as string, args[1] as string);
      if (channel === 'linear:relay-answer') return answerRelay(...(args as Parameters<typeof answerRelay>));
      throw new Error(`unexpected ${channel}`);
    }) as never;
    const sentWith: string[] = [];
    const linear: FetchLike = async (_url, init) => {
      sentWith.push((init.headers as Record<string, string>).Authorization);
      return new Response(JSON.stringify(viewerResponse()), { headers: { 'content-type': 'application/json' } });
    };
    const stopListening = onPush((channel, args) => {
      if (channel === 'linear:relay') void answerLinearRelay(invoke, safeStorage, args[0] as RelayRequest, linear);
    });

    const secretService = fakeSecretService();
    for (const running of [false, true]) {
      secretService.state.running = running;
      expect(linuxSecretService('Ouijit', secretService.calls)).toBeNull();
    }

    storeCredentialsIn(keptByAppStore);
    relayLinearThrough({ fetch: relayedFetch, ready: () => hasPushListeners() && hasLegacyCredentials() });
    invalidateCredentialCache();
    expect(await handOverLinearKeys(invoke, safeStorage)).toBe(0);
    expect(await legacyCredentials()).toHaveLength(3);
    expect(await resolveViewer(project)).toMatchObject({ workspaceId: 'workspace-acme' });
    expect(await resolveViewer('/no/key/of/its/own')).toMatchObject({ workspaceId: 'workspace-acme' });
    expect(sentWith).toEqual(['lin_api_project', 'lin_api_app']);
    expect((await writeCredential('lin_api_pasted')).success).toBe(false);
    stopListening();
    relayLinearThrough(null);

    secretService.state.locked = false;
    const keychain = linuxSecretService('Ouijit', secretService.calls)!;
    storeCredentialsIn(keychainStore(keychain, linuxUserData));
    secretService.state.locked = true;
    expect(await handOverLinearKeys(invoke, safeStorage)).toBe(0);
    expect(await legacyCredentials()).toHaveLength(3);

    secretService.state.locked = false;
    expect(await handOverLinearKeys(invoke, safeStorage)).toBe(2);
    expect(await legacyCredentials()).toEqual([
      { key: 'linear:credential:/elsewhere', ciphertext: Buffer.from('from another keychain').toString('base64') },
    ]);
    expect(await getGlobalSetting('linear:credential')).toBe(encrypted('lin_api_app'));
    expect(await readCredential()).toEqual({ apiKey: 'lin_api_app', storage: 'keychain', source: 'app' });
    expect(await readCredential(project)).toMatchObject({ apiKey: 'lin_api_project', source: 'project' });
  });
});
