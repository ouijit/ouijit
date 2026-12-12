/**
 * What ouid's modules take from Electron, for the plain Node build that runs on
 * another machine. There is no keychain there, so Linear's key cannot be kept.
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
