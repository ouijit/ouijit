/**
 * What ouid's modules take from Electron, for the plain Node build. There is no
 * `safeStorage` behind it: Linear's key goes in the Keychain or the Secret
 * Service instead, or stays with the app.
 */
export const app = {
  isReady: () => false,
  getLocale: () => Intl.DateTimeFormat().resolvedOptions().locale,
};

export const safeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: (): Buffer => {
    throw new Error('No keychain on this machine');
  },
  decryptString: (): string => {
    throw new Error('No keychain on this machine');
  },
};
