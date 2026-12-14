import koffi from 'koffi';
import { KeychainUnavailable, type Keychain } from './keychain';

export interface SecretServiceCalls {
  /** Whether the default collection exists and is unlocked; throws when no Secret Service answers. */
  defaultCollectionUnlocked(): boolean;
  lookup(attributes: Record<string, string>): string | null;
  store(label: string, attributes: Record<string, string>, secret: string): void;
  clear(attributes: Record<string, string>): void;
}

/**
 * Passwords in the Secret Service's default collection, or null where none
 * answers or that collection is locked. Every call checks the lock first:
 * libsecret would otherwise unlock it, which puts up a prompt ouid has no
 * window for.
 */
export function linuxSecretService(service: string, calls = loadLibsecret()): Keychain | null {
  if (!calls) return null;
  const keychain = secretServiceKeychain(service, calls);
  try {
    keychain.read('probe');
    return keychain;
  } catch {
    return null;
  }
}

function secretServiceKeychain(service: string, calls: SecretServiceCalls): Keychain {
  function unlocked<T>(run: () => T): T {
    let open: boolean;
    try {
      open = calls.defaultCollectionUnlocked();
    } catch (error) {
      throw new KeychainUnavailable((error as Error).message);
    }
    if (!open) throw new KeychainUnavailable('the default collection is locked or missing');
    return run();
  }
  return {
    read: (account) => unlocked(() => calls.lookup({ service, account })),
    write: (account, secret) => unlocked(() => calls.store(`${service} (${account})`, { service, account }, secret)),
    remove: (account) => unlocked(() => calls.clear({ service, account })),
  };
}

let loaded: SecretServiceCalls | null | undefined;

function loadLibsecret(): SecretServiceCalls | null {
  if (loaded === undefined) {
    try {
      loaded = process.platform === 'linux' ? bind() : null;
    } catch {
      loaded = null;
    }
  }
  return loaded;
}

const SCHEMA_NAME = 'app.ouijit.Credential';

function bind(): SecretServiceCalls {
  const secret = koffi.load('libsecret-1.so.0');
  const gobject = koffi.load('libgobject-2.0.so.0');
  const glib = koffi.load('libglib-2.0.so.0');

  const Attribute = koffi.struct('SecretSchemaAttribute', { name: 'const char *', type: 'int' });
  koffi.struct('SecretSchema', {
    name: 'const char *',
    flags: 'int',
    attributes: koffi.array(Attribute, 32),
    reserved: 'int',
    reserved1: 'void *',
    reserved2: 'void *',
    reserved3: 'void *',
    reserved4: 'void *',
    reserved5: 'void *',
    reserved6: 'void *',
    reserved7: 'void *',
  });
  const GError = koffi.struct('GError', { domain: 'uint32_t', code: 'int', message: 'const char *' });
  const freeError = glib.func('void g_error_free(void *error)');
  const unref = gobject.func('void g_object_unref(void *object)');
  koffi.disposable('SecretString', 'const char *', secret.func('void secret_password_free(void *)'));

  const getService = secret.func('void *secret_service_get_sync(int flags, void *cancellable, _Out_ void **error)');
  const forAlias = secret.func(
    'void *secret_collection_for_alias_sync(void *service, const char *alias, int flags, void *cancellable, _Out_ void **error)',
  );
  const isLocked = secret.func('int secret_collection_get_locked(void *collection)');
  const store = secret.func(
    'int secret_password_store_sync(SecretSchema *schema, const char *collection, const char *label, const char *password, void *cancellable, _Out_ void **error, ...)',
  );
  const lookup = secret.func(
    'SecretString secret_password_lookup_sync(SecretSchema *schema, void *cancellable, _Out_ void **error, ...)',
  );
  const clear = secret.func(
    'int secret_password_clear_sync(SecretSchema *schema, void *cancellable, _Out_ void **error, ...)',
  );

  const schema = {
    name: SCHEMA_NAME,
    flags: 0,
    attributes: [
      { name: 'service', type: 0 },
      { name: 'account', type: 0 },
      ...Array.from({ length: 30 }, () => ({ name: null, type: 0 })),
    ],
    reserved: 0,
  };

  function check<T>(run: (error: unknown[]) => T): T {
    const error: unknown[] = [null];
    const result = run(error);
    if (error[0]) {
      const message = String(koffi.decode(error[0], GError).message);
      freeError(error[0]);
      throw new Error(message);
    }
    return result;
  }

  /** libsecret's attribute varargs: name and value pairs, then NULL. */
  const varargs = (attributes: Record<string, string>) => [
    ...Object.entries(attributes).flatMap(([name, value]) => ['str', name, 'str', value]),
    'str',
    null,
  ];

  return {
    defaultCollectionUnlocked() {
      const service = check((error) => getService(0, null, error));
      try {
        const collection = check((error) => forAlias(service, 'default', 0, null, error));
        if (!collection) return false;
        try {
          return !isLocked(collection);
        } finally {
          unref(collection);
        }
      } finally {
        unref(service);
      }
    },
    lookup: (attributes) => check((error) => lookup(schema, null, error, ...varargs(attributes))) ?? null,
    store(label, attributes, password) {
      check((error) => store(schema, null, label, password, null, error, ...varargs(attributes)));
    },
    clear(attributes) {
      check((error) => clear(schema, null, error, ...varargs(attributes)));
    },
  };
}
