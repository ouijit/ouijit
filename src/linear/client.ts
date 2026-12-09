/**
 * The transport to Linear's GraphQL API, and what the SDK does not own:
 * classifying its errors into a `kind` the panel can render, and waiting out a
 * rate limit.
 *
 * Documents are sent through this rather than through `LinearClient`'s own
 * methods for two reasons. Its models resolve relations lazily — reading
 * `issue.assignee` off each row of a list is another request per row — and its
 * graphql client calls the global `fetch`, leaving nothing to replay a recorded
 * response through. The seam is the `fetchImpl` argument, defaulted in
 * production. Error parsing stays the SDK's: its classes are the contract.
 *
 * Main process only. The key is a closure argument and never leaves it: SDK and
 * HTTP errors carry request context, including headers, so everything logged or
 * thrown from here is built from the mapped error rather than the raw one.
 */

import {
  parseLinearError,
  AuthenticationLinearError,
  ForbiddenLinearError,
  RatelimitedLinearError,
  UsageLimitExceededLinearError,
  NetworkLinearError,
  InternalLinearError,
} from '@linear/sdk';
import { getLogger } from '../logger';
import type { LinearErrorKind } from './types';

const linearLog = getLogger().scope('linear:client');

export const LINEAR_API_URL = process.env.OUIJIT_LINEAR_API_URL || 'https://api.linear.app/graphql';

/**
 * What a project reads Linear with on a machine that keeps no key: its
 * requests go to the machine it is reached from, which adds its own key.
 */
export const RELAYED = 'relayed:';

let relay: { fetch: FetchLike; ready: () => boolean } | null = null;

export function relayLinearThrough(value: { fetch: FetchLike; ready: () => boolean } | null): void {
  relay = value;
}

export function linearRelayReady(): boolean {
  return relay?.ready() ?? false;
}

/** Attempts including the first, and the ceiling on the wait between them. */
const MAX_ATTEMPTS = 3;
const MAX_BACKOFF_MS = 30_000;
const REQUEST_TIMEOUT_MS = 30_000;

/** Linear's ceiling on one query, in complexity points. */
const MAX_QUERY_COMPLEXITY = 10_000;

export class LinearError extends Error {
  constructor(
    readonly kind: LinearErrorKind,
    message: string,
    /** How long until the budget refills, when Linear said. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'LinearError';
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Sends one document and returns its `data`, or throws a `LinearError`.
 *
 * `idempotent: false` marks a document that must not be sent twice — a lost
 * response is not a failed request, and `commentCreate` retried through one
 * posts the comment again.
 */
export type LinearRequest = <T>(
  query: string,
  variables?: Record<string, unknown>,
  options?: { idempotent?: boolean },
) => Promise<T>;

interface RawGraphQLError {
  message?: string;
  extensions?: { type?: string; code?: string; userPresentableMessage?: string };
}

export function createLinearRequest(apiKey: string, fetchImpl: FetchLike = fetch): LinearRequest {
  return async function request<T>(
    query: string,
    variables: Record<string, unknown> = {},
    options: { idempotent?: boolean } = {},
  ): Promise<T> {
    let attempt = 0;
    for (;;) {
      attempt++;
      try {
        const transport = relay && apiKey.startsWith(RELAYED) ? relay.fetch : fetchImpl;
        return await send<T>(apiKey, transport, query, variables);
      } catch (error) {
        const failure = error instanceof LinearError ? error : new LinearError('unknown', 'Linear request failed');
        const wait = waitFor(failure, attempt, options.idempotent ?? true);
        if (attempt >= MAX_ATTEMPTS || wait === null) throw failure;
        linearLog.warn('retrying after a failed request', { kind: failure.kind, attempt, waitMs: wait });
        await delay(wait);
      }
    }
  };
}

async function send<T>(
  apiKey: string,
  fetchImpl: FetchLike,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  let response: Response;
  try {
    response = await fetchImpl(LINEAR_API_URL, {
      method: 'POST',
      headers: {
        // Bare, with no `Bearer` prefix: that prefix is for OAuth tokens, and
        // an API key sent with it comes back as a silent 401.
        Authorization: apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      // Node's fetch waits five minutes for headers by default, which on a
      // stalled connection is a panel spinning that long before the retry runs.
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new LinearError('network', "Can't reach Linear. Check your connection.");
  }

  type Body = { data?: T; errors?: RawGraphQLError[] } | null;
  const body: Body = await response
    .json()
    .then((parsed: unknown) => parsed as Body)
    .catch((): Body => null);

  if (response.ok && body?.data && !body.errors?.length) {
    warnIfCostly(response.headers);
    return body.data;
  }

  throw classify(response, body?.errors ?? []);
}

/**
 * A single query may cost at most 10,000 complexity points, and the four-group
 * issue document is the only one here big enough to approach it. Said out loud
 * near the ceiling, so it is known before Linear starts refusing the query.
 */
function warnIfCostly(headers: Headers): void {
  const complexity = Number(headers.get('X-Complexity'));
  if (Number.isFinite(complexity) && complexity > MAX_QUERY_COMPLEXITY * 0.6) {
    linearLog.warn('query is approaching the single-query complexity ceiling', {
      complexity,
      ceiling: MAX_QUERY_COMPLEXITY,
    });
  }
}

/**
 * Exceeding a budget is **HTTP 400 with a `RATELIMITED` code**, not a 429 and
 * with no `Retry-After` — a shape anything watching for 429 misclassifies. The
 * code is checked before the SDK's own parsing for that reason.
 */
function classify(response: Response, errors: RawGraphQLError[]): LinearError {
  const first = errors[0];
  const message = first?.extensions?.userPresentableMessage ?? first?.message ?? `Linear answered ${response.status}.`;

  if (errors.some(isRateLimit)) {
    return new LinearError('rate-limited', message, resetDelay(response.headers));
  }

  const parsed = parseLinearError({
    response: { status: response.status, errors: errors as never },
  });

  if (parsed instanceof RatelimitedLinearError || parsed instanceof UsageLimitExceededLinearError) {
    return new LinearError('rate-limited', message, resetDelay(response.headers));
  }
  if (parsed instanceof AuthenticationLinearError || parsed instanceof ForbiddenLinearError) {
    return new LinearError('unauthorized', "Linear didn't accept the API key.");
  }
  if (parsed instanceof NetworkLinearError || parsed instanceof InternalLinearError) {
    return new LinearError('network', "Linear isn't responding. Try again in a moment.");
  }
  return new LinearError('unknown', message);
}

function isRateLimit(error: RawGraphQLError): boolean {
  const marks = [error.extensions?.code, error.extensions?.type, error.message];
  return marks.some((mark) => typeof mark === 'string' && mark.toUpperCase().replace(/[^A-Z]/g, '') === 'RATELIMITED');
}

/**
 * Both reset headers are UTC epoch milliseconds. Whichever budget is further
 * out is the one to wait for; without either, the request is not retried.
 */
function resetDelay(headers: Headers): number | undefined {
  const resets = ['X-RateLimit-Requests-Reset', 'X-RateLimit-Complexity-Reset']
    .map((name) => Number(headers.get(name)))
    .filter((value) => Number.isFinite(value) && value > 0);
  if (resets.length === 0) return undefined;
  return Math.max(0, Math.max(...resets) - Date.now());
}

/**
 * How long to wait before trying again, or null for not trying again.
 *
 * A budget that refills in seconds is worth waiting out. One that refills in
 * forty minutes is not: sitting on it would hang the panel for a minute and
 * fail anyway, where the message says what happened straight away.
 *
 * A rate limit means Linear refused the document, so resending it is safe. A
 * network failure means the answer was lost, which for a non-idempotent
 * document could mean it was applied — those give up instead.
 */
function waitFor(failure: LinearError, attempt: number, idempotent: boolean): number | null {
  if (failure.kind === 'network') return idempotent ? Math.min(MAX_BACKOFF_MS, 2 ** attempt * 500) : null;
  if (failure.kind !== 'rate-limited') return null;
  return failure.retryAfterMs != null && failure.retryAfterMs <= MAX_BACKOFF_MS ? failure.retryAfterMs : null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
