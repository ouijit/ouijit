import type { IpcInvokeContract } from '../ipc/contract';

type Channel = 'linear:legacy-keys' | 'linear:adopt-key';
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
