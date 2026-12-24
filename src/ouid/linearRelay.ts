/**
 * Linear for a machine reached over SSH, which keeps no key of its own: each
 * request it would send goes instead to the ouid it is reached from, which
 * sends it with its own key and hands back the response. The key never leaves
 * the machine that keeps it.
 */

import * as os from 'node:os';
import { hasPushListeners, pushRaw } from '../ipc/helpers';
import { LINEAR_API_URL, RELAYED, type FetchLike } from '../linear/client';
import { readCredential } from '../linear/credentials';
import type { RelayAnswer } from '../types';
import { PRODUCT_NAME } from '../appIdentity';

export interface RelayRequest {
  id: number;
  /** The project, as the machine sending it names it. */
  project: string;
  body: string;
}

const TIMEOUT_MS = 30_000;
const waiting = new Map<number, (answer: RelayAnswer | null) => void>();
let next = 0;

/** The far side: a request handed to whoever reaches this ouid. */
export const relayedFetch: FetchLike = (_url, init) =>
  new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => settle(null), TIMEOUT_MS);
    function settle(answer: RelayAnswer | null) {
      clearTimeout(timer);
      waiting.delete(id);
      if (answer) resolve(new Response(answer.body, { status: answer.status, headers: answer.headers }));
      else reject(new Error(`No answer from the machine ${PRODUCT_NAME} is reached from`));
    }
    waiting.set(id, settle);
    const authorization = String((init.headers as Record<string, string>).Authorization ?? '');
    const request: RelayRequest = { id, project: authorization.slice(RELAYED.length), body: String(init.body) };
    pushRaw('linear:relay', [request]);
  });

export const relayReady = hasPushListeners;

export function answerRelay(id: number, answer: RelayAnswer): void {
  waiting.get(id)?.(answer);
}

/** The near side: send it with this machine's key for the project, named as this machine names it. */
export async function sendRelayed(project: string | undefined, body: string): Promise<RelayAnswer> {
  const credential = await readCredential(project);
  return sendWithKey(credential && credential.storage !== 'relayed' ? credential.apiKey : null, body);
}

export async function sendWithKey(
  apiKey: string | null,
  body: string,
  fetchImpl: FetchLike = fetch,
): Promise<RelayAnswer> {
  if (!apiKey) {
    const message = `No Linear API key on ${os.hostname()}. Add one in App Settings.`;
    return {
      status: 401,
      headers: [['content-type', 'application/json']],
      body: JSON.stringify({ errors: [{ message, extensions: { type: 'authentication error' } }] }),
    };
  }
  try {
    const response = await fetchImpl(LINEAR_API_URL, {
      method: 'POST',
      headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: response.status, headers: [...response.headers], body: await response.text() };
  } catch {
    return { status: 502, headers: [], body: '' };
  }
}
