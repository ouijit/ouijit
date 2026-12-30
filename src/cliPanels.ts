/**
 * CLI ↔ renderer panel bridge.
 *
 * The CLI's `markdown` and `preview` commands operate on a terminal's live
 * panels, which are owned by the renderer (`terminalInstances`). The main
 * process can't read or mutate them directly, so this module forwards each op
 * to the renderer over a `cli:panel-op` push and awaits the matching
 * `cli-panels:respond` reply, correlated by an incrementing request id. The
 * renderer answers from a listener installed for the life of the window, so a
 * timeout here means the window itself is not answering.
 *
 * These ops are the only way a panel appears without a click, and they always
 * reflect what's on screen. `ouijit tag`, `terminal` and an approved `ask`
 * cross the same bridge on channels of their own, since tags, the xterm buffer
 * and runners live there too.
 */

import { hasPushListeners, typedHandle, typedPush } from './ipc/helpers';
import { getLogger } from './logger';
import {
  TERMINAL_READY_WAIT_MS,
  type CliPanelOp,
  type CliPanelResponse,
  type CliTagOp,
  type CliTagResponse,
  type CliTerminalOp,
  type CliTerminalResponse,
  type CliAskOp,
  type CliAskResponse,
} from './types';
import type { IpcPushContract } from './ipc/contract';
import type { CaptureShot, CaptureShotRequest } from './capture/types';

const cliPanelsLog = getLogger().scope('cliPanels');

/** How long to wait for the renderer's reply before giving up. */
const REQUEST_TIMEOUT_MS = TERMINAL_READY_WAIT_MS + 2000;
/** A window says it has a move the moment it hears of it. */
const TAKEN_WITHIN_MS = 3000;

let nextRequestId = 1;

interface Pending {
  resolve: (response: never) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<number, Pending>();

function settle(
  requestId: number,
  response: { ok: boolean } | CliPanelResponse | CliTagResponse | CliTerminalResponse | CliAskResponse | CaptureShot,
): void {
  const entry = pending.get(requestId);
  if (!entry) return; // late or duplicate reply — request already settled
  clearTimeout(entry.timer);
  pending.delete(requestId);
  entry.resolve(response as never);
}

export function initCliPanels(): void {
  typedHandle('cli-panels:respond', (requestId, response) => settle(requestId, response));
  typedHandle('cli-tags:respond', (requestId, response) => settle(requestId, response));
  typedHandle('cli-terminals:respond', (requestId, response) => settle(requestId, response));
  typedHandle('cli-task-completed:taken', (requestId) => settle(requestId, { ok: true }));
  typedHandle('cli-asks:respond', (requestId, response) => settle(requestId, response));
  typedHandle('capture:shot', (requestId, response) => settle(requestId, response));
}

/**
 * Push an op to the renderer and resolve with its reply. Resolves with
 * `{ ok: false }` (never rejects) when the renderer is gone or doesn't answer,
 * so callers translate a single failure shape into an HTTP error.
 */
function request<R extends { ok: boolean; error?: string }>(
  push: (requestId: number) => void,
  logContext: Record<string, unknown>,
  timeout: { ms: number; response?: R } = { ms: REQUEST_TIMEOUT_MS },
): Promise<R> {
  if (!hasPushListeners()) {
    return Promise.resolve({ ok: false, error: 'Ouijit window is not available' } as R);
  }

  const requestId = nextRequestId++;
  return new Promise<R>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      if (timeout.response) {
        resolve(timeout.response);
        return;
      }
      cliPanelsLog.warn('cli op timed out', { requestId, ...logContext });
      resolve({ ok: false, error: 'Ouijit window did not respond — try again in a moment' } as R);
    }, timeout.ms);

    pending.set(requestId, { resolve, timer });
    push(requestId);
  });
}

/** A move to Done for a window to run the hook of. Not `ok` where no window took it. */
export function cliDoneRequest(move: IpcPushContract['cli:task-completed']['args'][0]): Promise<{ ok: boolean }> {
  return request(
    (requestId) => typedPush('cli:task-completed', { ...move, requestId }),
    { taskNumber: move.taskNumber, action: 'done' },
    { ms: TAKEN_WITHIN_MS },
  );
}

export function cliPanelRequest(op: Omit<CliPanelOp, 'requestId'>): Promise<CliPanelResponse> {
  return request((requestId) => typedPush('cli:panel-op', { requestId, ...op }), {
    ptyId: op.ptyId,
    action: op.action,
    kind: op.kind,
  });
}

export function cliTerminalRequest(op: Omit<CliTerminalOp, 'requestId'>): Promise<CliTerminalResponse> {
  return request((requestId) => typedPush('cli:terminal-op', { requestId, ...op }), {
    ptyId: op.ptyId,
    action: op.action,
  });
}

/** Start an ask the user approved in a runner on its card; the window reports the run's end on its own. */
export function cliAskRunRequest(op: Omit<CliAskOp, 'requestId'>): Promise<CliAskResponse> {
  return request((requestId) => typedPush('cli:ask-op', { requestId, ...op }), {
    fromPtyId: op.fromPtyId,
    action: 'ask-run',
  });
}

export function cliTagRequest(op: Omit<CliTagOp, 'requestId'>): Promise<CliTagResponse> {
  return request((requestId) => typedPush('cli:tag-op', { requestId, ...op }), {
    ptyId: op.ptyId,
    action: op.action,
  });
}

export function captureShot(op: Omit<CaptureShotRequest, 'requestId'>): Promise<CaptureShot> {
  return request((requestId) => typedPush('capture:shoot', { requestId, ...op }), { action: 'capture' });
}
