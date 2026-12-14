import koffi from 'koffi';

export interface Keychain {
  read(account: string): string | null;
  write(account: string, secret: string): void;
  remove(account: string): void;
}

/** The keychain is locked, or reading the item would mean asking the user. */
export class KeychainUnavailable extends Error {
  constructor(reason: string) {
    super(`The keychain cannot be used without asking (${reason})`);
    this.name = 'KeychainUnavailable';
  }
}

const errSecItemNotFound = -25300;
const errSecDuplicateItem = -25299;
const UNAVAILABLE = new Set([-25308, -25291, -25294, -25293]);
const UTF8 = 0x08000100;

let loaded: ((service: string) => Keychain) | null | undefined;

/**
 * Generic passwords in the login keychain, through Security.framework, or null
 * off macOS. A read whose ACL would put up a dialog fails instead: ouid has no
 * window, and launchd starts it when nobody may be there to answer.
 */
export function macKeychain(service: string): Keychain | null {
  if (loaded === undefined) loaded = process.platform === 'darwin' ? load() : null;
  return loaded?.(service) ?? null;
}

function load(): ((service: string) => Keychain) | null {
  try {
    return bind();
  } catch {
    return null;
  }
}

function bind(): (service: string) => Keychain {
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const sec = koffi.load('/System/Library/Frameworks/Security.framework/Security');
  const cfString = cf.func('void *CFStringCreateWithCString(void *alloc, const char *text, uint32_t encoding)');
  const cfData = cf.func('void *CFDataCreate(void *alloc, const uint8_t *bytes, long length)');
  const cfDataLength = cf.func('long CFDataGetLength(void *data)');
  const cfDataBytes = cf.func('void *CFDataGetBytePtr(void *data)');
  const cfDictionary = cf.func(
    'void *CFDictionaryCreate(void *alloc, void **keys, void **values, long count, void *keyCallBacks, void *valueCallBacks)',
  );
  const cfRelease = cf.func('void CFRelease(void *ref)');
  const add = sec.func('int SecItemAdd(void *attributes, void *result)');
  const copy = sec.func('int SecItemCopyMatching(void *query, _Out_ void **result)');
  const update = sec.func('int SecItemUpdate(void *query, void *attributes)');
  const remove = sec.func('int SecItemDelete(void *query)');
  // Process-wide. kSecUseAuthenticationUI covers an item's own prompt; this covers a locked or missing keychain's.
  sec.func('int SecKeychainSetUserInteractionAllowed(bool allowed)')(false);

  const constant = (lib: ReturnType<typeof koffi.load>, name: string) => koffi.decode(lib.symbol(name), 'void *');
  const k = Object.fromEntries(
    [
      'kSecClass',
      'kSecClassGenericPassword',
      'kSecAttrService',
      'kSecAttrAccount',
      'kSecValueData',
      'kSecReturnData',
      'kSecMatchLimit',
      'kSecMatchLimitOne',
      'kSecUseAuthenticationUI',
      'kSecUseAuthenticationUIFail',
    ].map((name) => [name, constant(sec, name)]),
  );
  const yes = constant(cf, 'kCFBooleanTrue');
  const keyCallBacks = cf.symbol('kCFTypeDictionaryKeyCallBacks');
  const valueCallBacks = cf.symbol('kCFTypeDictionaryValueCallBacks');

  function withQuery<T>(
    service: string,
    account: string,
    extra: Array<[unknown, unknown]>,
    run: (query: unknown) => T,
  ): T {
    const made = [cfString(null, service, UTF8), cfString(null, account, UTF8)];
    const entries: Array<[unknown, unknown]> = [
      [k.kSecClass, k.kSecClassGenericPassword],
      [k.kSecAttrService, made[0]],
      [k.kSecAttrAccount, made[1]],
      [k.kSecUseAuthenticationUI, k.kSecUseAuthenticationUIFail],
      ...extra,
    ];
    const query = cfDictionary(
      null,
      entries.map(([key]) => key),
      entries.map(([, value]) => value),
      entries.length,
      keyCallBacks,
      valueCallBacks,
    );
    made.push(query);
    try {
      return run(query);
    } finally {
      for (const ref of made) cfRelease(ref);
    }
  }

  function check(status: number): void {
    if (status === 0) return;
    if (UNAVAILABLE.has(status)) throw new KeychainUnavailable(`OSStatus ${status}`);
    throw new Error(`Keychain call failed (OSStatus ${status})`);
  }

  function withData<T>(secret: string, run: (data: unknown) => T): T {
    const bytes = Buffer.from(secret, 'utf8');
    const data = cfData(null, bytes, bytes.length);
    try {
      return run(data);
    } finally {
      cfRelease(data);
    }
  }

  return (service) => ({
    read(account) {
      return withQuery(
        service,
        account,
        [
          [k.kSecReturnData, yes],
          [k.kSecMatchLimit, k.kSecMatchLimitOne],
        ],
        (query) => {
          const result: unknown[] = [null];
          const status = copy(query, result) as number;
          if (status === errSecItemNotFound) return null;
          check(status);
          try {
            const length = Number(cfDataLength(result[0]));
            return Buffer.from(koffi.view(cfDataBytes(result[0]), length)).toString('utf8');
          } finally {
            cfRelease(result[0]);
          }
        },
      );
    },
    write(account, secret) {
      withData(secret, (data) => {
        const added = withQuery(service, account, [[k.kSecValueData, data]], (query) => add(query, null) as number);
        if (added !== errSecDuplicateItem) return check(added);
        const changes = cfDictionary(null, [k.kSecValueData], [data], 1, keyCallBacks, valueCallBacks);
        try {
          check(withQuery(service, account, [], (query) => update(query, changes) as number));
        } finally {
          cfRelease(changes);
        }
      });
    },
    remove(account) {
      const status = withQuery(service, account, [], (query) => remove(query) as number);
      if (status !== errSecItemNotFound) check(status);
    },
  });
}
