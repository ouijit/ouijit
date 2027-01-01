/**
 * Per-PTY API authentication.
 *
 * Every PTY (host or sandbox) is issued a random bearer token at spawn
 * time. The token lives in this module's in-memory map for the life of
 * the PTY. What runs in the PTY reads it from a file, named by
 * OUIJIT_API_TOKEN_FILE; the hook server and REST router validate
 * `Authorization: Bearer <token>` on every request and attach
 * `{ ptyId, scope }` to the request context.
 *
 * Sandbox-scoped tokens can only reach a small allowlist of routes
 * (defined in api/router.ts). Host-scoped tokens can reach everything.
 *
 * Tokens are revoked when the PTY exits.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getLogger } from './logger';
import { getUserDataPath, privateDir } from './paths';
import type { SandboxSpec } from './sandbox/types';

const authLog = getLogger().scope('apiAuth');

export type ApiScope = 'host' | 'sandbox';

export interface AuthContext {
  ptyId: string;
  scope: ApiScope;
  /** Where a command token's command runs, which its PTY, often a host shell, does not say. */
  sandbox?: SandboxSpec;
}

const tokens = new Map<string, AuthContext>();
const ptyToToken = new Map<string, string>();
/** Sandbox-scoped tokens handed to commands run under `ouijit sandbox` in a PTY. */
const commandTokens = new Map<string, Set<string>>();

const tokenFile = (name: string) => path.join(getUserDataPath(), 'ouid', 'tokens', name);
const nameOf = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Puts a token in a file, as a session's by its id or a command's. On macOS a
 * sandboxed process can read any other's environment and arguments, but no
 * sandbox may read ouid's folder, except for a file it was granted.
 */
export function writeTokenFile(token: string, name = nameOf(token)): string {
  const file = tokenFile(name);
  privateDir(path.dirname(file));
  // In place: on Linux a running sandbox's grant is on the file, not its path.
  fs.writeFileSync(file, token, { mode: 0o600 });
  return file;
}

const dropTokenFile = (name: string) => fs.rmSync(tokenFile(name), { force: true });

export function issueToken(ptyId: string, scope: ApiScope): string {
  const existing = ptyToToken.get(ptyId);
  if (existing) {
    // PtyIds are generated per-spawn and should be unique. If we see a
    // collision, something in the spawn lifecycle is off — log it so
    // the bug is visible rather than silently clobbering the old token.
    authLog.warn('re-issuing token for already-known ptyId', { ptyId });
    tokens.delete(existing);
  }

  const token = randomBytes(32).toString('hex');
  tokens.set(token, { ptyId, scope });
  ptyToToken.set(ptyId, token);
  return token;
}

/**
 * Register a caller-supplied token instead of a random one. Only used by
 * capture mode so an external driver can authenticate without spawning a PTY.
 */
export function registerStaticToken(token: string, ptyId: string, scope: ApiScope): void {
  if (ptyToToken.has(ptyId)) {
    const existing = ptyToToken.get(ptyId)!;
    tokens.delete(existing);
  }
  tokens.set(token, { ptyId, scope });
  ptyToToken.set(ptyId, token);
}

/** A sandbox-scoped token for one command inside a PTY; it dies with the PTY at the latest. */
export function issueCommandToken(ptyId: string, sandbox?: SandboxSpec): string {
  const token = randomBytes(32).toString('hex');
  tokens.set(token, { ptyId, scope: 'sandbox', ...(sandbox && { sandbox }) });
  const forPty = commandTokens.get(ptyId) ?? new Set<string>();
  forPty.add(token);
  commandTokens.set(ptyId, forPty);
  return token;
}

/** Only a token issued to `ptyId` by `issueCommandToken` is revoked. */
export function revokeCommandToken(ptyId: string, token: string): boolean {
  if (!commandTokens.get(ptyId)?.delete(token)) return false;
  tokens.delete(token);
  dropTokenFile(nameOf(token));
  return true;
}

export function revokeToken(ptyId: string): void {
  const token = ptyToToken.get(ptyId);
  if (token) {
    tokens.delete(token);
    ptyToToken.delete(ptyId);
    dropTokenFile(ptyId);
  }
  for (const commandToken of commandTokens.get(ptyId) ?? []) revokeCommandToken(ptyId, commandToken);
  commandTokens.delete(ptyId);
}

export function revokeAllTokens(): void {
  tokens.clear();
  ptyToToken.clear();
  commandTokens.clear();
}

/**
 * Validate a bearer token against every stored entry using a
 * constant-time comparison. A direct Map.get lookup would be O(1) but
 * V8's string equality can short-circuit on the first mismatched byte,
 * which in principle leaks prefix information over HTTP timing. The
 * token set is small (one per PTY, bounded to the user's active
 * sessions) so the linear scan cost is not a concern; constant-time
 * per-entry comparison is the property we need.
 */
export function verifyToken(candidate: string): AuthContext | null {
  if (!candidate) return null;

  const candidateBuf = Buffer.from(candidate, 'utf8');
  for (const [stored, entry] of tokens) {
    const storedBuf = Buffer.from(stored, 'utf8');
    if (storedBuf.length !== candidateBuf.length) continue;
    if (timingSafeEqual(storedBuf, candidateBuf)) return entry;
  }
  return null;
}

const starting = new Map<string, Promise<void>>();

/**
 * Hold what a terminal's program asks until the returned function is called:
 * it runs, with its token, before ouid has attached to it and can say which
 * project, task and sandbox it is in.
 */
export function holdCallsFrom(ptyId: string): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  starting.set(ptyId, promise);
  return () => {
    starting.delete(ptyId);
    resolve();
  };
}

/**
 * Parse an Authorization header and return the auth context if the
 * bearer token is valid, once its terminal has started.
 */
export async function authenticateRequest(authHeader: string | undefined): Promise<AuthContext | null> {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) return null;
  const auth = verifyToken(match[1].trim());
  if (auth) await starting.get(auth.ptyId);
  return auth;
}
