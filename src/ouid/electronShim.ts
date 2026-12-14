/**
 * What ouid's modules take from Electron, for the plain Node build. There is no
 * `safeStorage` behind it: on a Mac Linear's key goes in the Keychain instead,
 * and elsewhere it cannot be kept.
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
