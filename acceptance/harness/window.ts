import type { Ouid } from './ouid';

/**
 * What ouid asks of the window: `ouijit terminal open`, `chat open`, `session
 * read/paste/close`, tags, panels and asks are pushed to a connected client as
 * `cli:<kind>-op` and settled by its `cli-<kind>s:respond`. The app's renderer
 * answers them; this stands in for it, as any client of the protocol may.
 */
export type OpKind = 'terminal' | 'tag' | 'panel' | 'ask';

export interface Op {
  requestId: number;
  action?: string;
  [key: string]: unknown;
}

export interface OpResponse {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

export type OpHandler = (op: Op) => OpResponse | undefined | Promise<OpResponse | undefined>;

export interface TestWindow {
  /** Every op received, oldest first. */
  ops: Array<{ kind: OpKind; op: Op }>;
  /** What each terminal has printed, as it arrived. */
  output(ptyId: string): string;
  /** Answers `kind` ops with `handler` first; one returning undefined falls through to the defaults. */
  handle(kind: OpKind, handler: OpHandler): void;
  close(): void;
}

const strip = (text: string) =>
  text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '');

interface ChatNode {
  kind: string;
  text?: string;
}

async function openTerminal(ouid: Ouid, op: Op): Promise<OpResponse> {
  const projectPath = op.projectPath as string | undefined;
  if (!projectPath) return { ok: false, error: 'Missing project' };
  let cwd = projectPath;
  let taskId: number | null = null;
  if (op.taskNumber != null) {
    const task = await ouid.call<{ taskNumber: number; branch?: string; worktreePath?: string } | null>(
      'task:get-by-number',
      projectPath,
      op.taskNumber,
    );
    if (!task) return { ok: false, error: `Task ${op.taskNumber} not found` };
    if (!task.branch || !task.worktreePath) {
      return { ok: false, error: `Task ${op.taskNumber} is not started; start it with ouijit task start` };
    }
    cwd = task.worktreePath;
    taskId = task.taskNumber;
  }
  const chat = op.chat as { id?: string; agent?: string; prompt?: string; model?: string } | undefined;
  const sandbox = op.sandbox as string | undefined;
  if (chat) {
    const id = chat.id ?? `pty-test-${Date.now().toString(36)}`;
    // ouid holds chat:start (without eager) and chat:prompt until the agent has launched, which can outlast the CLI's wait for the window.
    await ouid.call('chat:start', {
      id,
      eager: true,
      agent: chat.agent ?? 'claude',
      projectPath,
      cwd,
      taskId,
      ...(taskId !== null && { worktreePath: cwd }),
      ...(sandbox && { sandbox }),
      ...(chat.model && { model: chat.model }),
    });
    if (chat.prompt) void ouid.call('chat:prompt', id, { text: chat.prompt }, 'auto').catch(() => undefined);
    return { ok: true, ptyId: id };
  }
  const spawned = await ouid.call<{ success: boolean; ptyId?: string; error?: string }>('pty:spawn', {
    cwd,
    projectPath,
    cols: 80,
    rows: 24,
    ...(taskId !== null && { taskId, worktreePath: cwd }),
    ...(sandbox && { sandbox }),
  });
  return spawned.success ? { ok: true, ptyId: spawned.ptyId } : { ok: false, error: spawned.error };
}

async function terminalOp(ouid: Ouid, op: Op, output: Map<string, string>): Promise<OpResponse> {
  if (op.action === 'open') return openTerminal(ouid, op);
  const ptyId = op.ptyId as string;
  const chat = await ouid.call<{ nodes: ChatNode[] } | null>('chat:snapshot', ptyId).catch(() => null);
  if (op.action === 'close') {
    if (chat) await ouid.call('chat:stop', ptyId);
    else ouid.send('pty:kill', ptyId);
    return { ok: true, ptyId };
  }
  if (op.action === 'paste') return { ok: true, ptyId };
  const lines = (op.lines as number | undefined) ?? 100;
  const text = chat
    ? chat.nodes
        .filter((node) => node.text && (node.kind === 'user_message' || node.kind === 'assistant_message'))
        .map((node) => node.text)
        .join('\n')
    : strip(output.get(ptyId) ?? '');
  return { ok: true, ptyId, text: text.split('\n').slice(-lines).join('\n'), alternateScreen: false };
}

/** Connects a stand-in window to `ouid`, answering terminal ops as the app does and refusing the rest. */
export function openWindow(ouid: Ouid): TestWindow {
  const handlers = new Map<OpKind, OpHandler[]>();
  const output = new Map<string, string>();
  const ops: TestWindow['ops'] = [];
  const off = ouid.onPush((channel, args) => {
    const data = /^pty:data:(.+)$/.exec(channel);
    if (data) {
      output.set(data[1], (output.get(data[1]) ?? '') + String(args[0]));
      return;
    }
    const kind = /^cli:(terminal|tag|panel|ask)-op$/.exec(channel)?.[1] as OpKind | undefined;
    if (!kind) return;
    const op = args[0] as Op;
    ops.push({ kind, op });
    void (async (): Promise<OpResponse> => {
      for (const handler of handlers.get(kind) ?? []) {
        const response = await handler(op);
        if (response) return response;
      }
      if (kind === 'terminal') return terminalOp(ouid, op, output);
      return { ok: false, error: `the test window does not handle ${kind} ${op.action ?? ''}` };
    })()
      .catch((error): OpResponse => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      .then((response) => ouid.call(`cli-${kind}s:respond`, op.requestId, response))
      .catch(() => undefined);
  });
  return {
    ops,
    output: (ptyId) => output.get(ptyId) ?? '',
    handle(kind, handler) {
      handlers.set(kind, [...(handlers.get(kind) ?? []), handler]);
    },
    close: off,
  };
}
