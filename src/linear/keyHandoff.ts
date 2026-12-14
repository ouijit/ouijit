import type { IpcInvokeContract } from '../ipc/contract';
import { sendWithKey, type RelayRequest } from '../ouid/linearRelay';
import type { FetchLike } from './client';
import { linearCredentialKey } from './credentials';

type Channel = 'linear:legacy-keys' | 'linear:adopt-key' | 'linear:relay-answer';
type Invoke = <C extends Channel>(
  channel: C,
  args: IpcInvokeContract[C]['args'],
) => Promise<IpcInvokeContract[C]['return']>;

interface Decrypter {
  isEncryptionAvailable(): boolean;
  decryptString(ciphertext: Buffer): string;
}

/**
 * Runs in the app, which still has `safeStorage`: decrypts each Linear key an
 * Electron ouid left behind and hands it to a plain Node ouid to keep. ouid
 * drops a row only once it has the key, so an interrupted handoff is picked up
 * at the next launch. Returns how many keys ouid now keeps.
 */
export async function handOverLinearKeys(invoke: Invoke, safeStorage: Decrypter): Promise<number> {
  const legacy = await invoke('linear:legacy-keys', []);
  if (!legacy.length || !safeStorage.isEncryptionAvailable()) return 0;
  let adopted = 0;
  for (const { key, ciphertext } of legacy) {
    let apiKey: string;
    try {
      apiKey = safeStorage.decryptString(Buffer.from(ciphertext, 'base64'));
    } catch {
      continue;
    }
    if ((await invoke('linear:adopt-key', [key, apiKey])).adopted) adopted++;
  }
  return adopted;
}

/**
 * Runs in the app, for a local ouid with nowhere to keep a key: it leaves the
 * rows in place and sends Linear's requests here, to go out with the project's
 * key or the app's.
 */
export async function answerLinearRelay(
  invoke: Invoke,
  safeStorage: Decrypter,
  request: RelayRequest,
  fetchImpl?: FetchLike,
): Promise<void> {
  const legacy = await invoke('linear:legacy-keys', []);
  const row =
    legacy.find(({ key }) => key === linearCredentialKey(request.project || undefined)) ??
    legacy.find(({ key }) => key === linearCredentialKey());
  let apiKey: string | null = null;
  if (row && safeStorage.isEncryptionAvailable()) {
    try {
      apiKey = safeStorage.decryptString(Buffer.from(row.ciphertext, 'base64'));
    } catch {
      apiKey = null;
    }
  }
  await invoke('linear:relay-answer', [request.id, await sendWithKey(apiKey, request.body, fetchImpl)]);
}
