import { randomUUID } from 'node:crypto';
import type { DriverSession, UserInput } from '../agents';
import type { ChatDelivery } from './startOptions';
import type { ChatAttachment, UserMessageNode, WakeNote } from './model';
import { chatLog, type HostedSession } from './hostedSession';

export interface PromptInput {
  text: string;
  attachments?: ChatAttachment[];
  wake?: boolean;
  notes?: WakeNote[];
  from?: string;
  quiet?: boolean;
}

/**
 * Send a message. `auto` steers a running turn where the agent can, queues it
 * where it cannot, and starts a turn when the agent is idle.
 */
export async function deliverPrompt(
  session: HostedSession,
  driver: DriverSession,
  input: PromptInput,
  delivery: ChatDelivery,
  busy: boolean,
): Promise<string> {
  const node = messageNode(input);
  const userInput: UserInput & { id: string } = { id: node.id, text: node.text, attachments: node.attachments };
  if (!busy && session.queued.length > 0) {
    hold(session, node);
    await drainQueue(session);
    return node.id;
  }
  if (!busy) {
    // Any the agent never read, from a turn that was stopped, stay where they were sent.
    for (const id of [...session.unread.keys()]) session.forgetUnread(id);
    session.emit({ type: 'node', node });
    session.emit({ type: 'session', patch: { status: 'running', quiet: node.quiet === true } });
    await runTurn(session, () => driver.prompt(userInput));
    return node.id;
  }
  const wantsSteer = delivery === 'steer' || (delivery === 'auto' && driver.capabilities.steer);
  // Held by Ouijit during a compaction, which would otherwise take the message into what it summarizes;
  // and behind anything Ouijit holds already, which nothing sent after it may pass.
  const held =
    session.queued.length > 0 ||
    !!session.info.compacting ||
    (!(wantsSteer && driver.capabilities.steer) && !driver.capabilities.queue);
  if (held) {
    hold(session, node);
  } else if (wantsSteer && driver.capabilities.steer) {
    session.unread.set(node.id, false);
    session.emit({ type: 'node', node: { ...node, delivery: 'steer', unread: true } });
    await runTurn(session, () => driver.send(userInput, 'steer'));
  } else {
    session.unread.set(node.id, false);
    session.emit({ type: 'node', node: { ...node, delivery: 'queued', unread: true } });
    await runTurn(session, () => driver.send(userInput, 'queue'));
  }
  return node.id;
}

function messageNode(input: PromptInput): UserMessageNode {
  return {
    id: `user-${randomUUID()}`,
    kind: 'user_message',
    parentId: null,
    createdAt: Date.now(),
    text: input.text,
    attachments: input.attachments ?? [],
    delivery: 'prompt',
    ...(input.wake && { wake: true }),
    ...(input.notes?.length && { notes: input.notes }),
    ...(input.from && { from: input.from }),
    ...(input.quiet && { quiet: true }),
  };
}

/** A message for an agent that could not start, shown as sent and sent to it once it starts. */
export function holdForLaunch(session: HostedSession, input: PromptInput): string {
  const node = { ...messageNode(input), held: true };
  session.queued.push(node);
  session.emit({ type: 'node', node });
  return node.id;
}

/** Last in Ouijit's queue, sent once the turn running now, and whatever was sent before it, is over. */
export function holdForNextTurn(session: HostedSession, input: PromptInput): string {
  const node = messageNode(input);
  hold(session, node);
  return node.id;
}

function hold(session: HostedSession, node: UserMessageNode, held = true): void {
  const queued = { ...node, delivery: 'queued' as const, ...(held && { held: true }) };
  session.queued.push(queued);
  session.emit({ type: 'node', node: queued });
}

/**
 * A command that cannot run mid-turn, held in the queue as the message it was
 * typed as, and run in its place when the turn ends.
 */
export function holdCommand(session: HostedSession, text: string, run: () => Promise<void>): string {
  const id = `user-${randomUUID()}`;
  // Not kept past a restart: the command goes with the turn it waited on.
  hold(
    session,
    { id, kind: 'user_message', parentId: null, createdAt: Date.now(), text, attachments: [], delivery: 'queued' },
    false,
  );
  session.queuedCommands.set(id, run);
  return id;
}

/** A mode picked during the turn takes effect first, so a queued message runs under it. */
export async function endTurn(session: HostedSession): Promise<void> {
  const pending = session.info.pendingMode;
  if (pending && session.driver?.setMode) {
    try {
      await session.driver.setMode(pending);
      session.emit({ type: 'session', patch: { mode: pending, pendingMode: null } });
    } catch (error) {
      chatLog.warn('mode did not apply', { id: session.info.id, mode: pending, error: String(error) });
      session.emit({ type: 'session', patch: { pendingMode: null } });
    }
  }
  await drainQueue(session);
}

let queuesHeld = false;

/** While ouid waits to restart, a queued message waits for the next one, which sends it. */
export function holdQueues(held: boolean): void {
  queuesHeld = held;
}

async function drainQueue(session: HostedSession): Promise<void> {
  if (queuesHeld) return;
  const next = session.queued.shift();
  if (!next || !session.driver) return;
  const driver = session.driver;
  const command = session.queuedCommands.get(next.id);
  session.queuedCommands.delete(next.id);
  if (command) {
    session.emit({ type: 'remove', ids: [next.id] });
    return runTurn(session, command);
  }
  // Already after whatever the finished turn wrote, and ahead of the rest of the queue. Still held, and
  // so sent again by the next ouid, until the agent has it.
  const handed = { ...next, delivery: 'prompt' as const, createdAt: Date.now() };
  session.emit({ type: 'node', node: handed });
  session.emit({ type: 'session', patch: { status: 'running', quiet: next.quiet === true } });
  try {
    await runTurn(session, () => driver.prompt({ id: next.id, text: next.text, attachments: next.attachments }));
  } finally {
    session.emit({ type: 'node', node: { ...handed, held: undefined } });
  }
}

/** A driver call failing ends the turn with the failure in the transcript rather than an exception. */
export async function runTurn(session: HostedSession, call: () => Promise<void>): Promise<void> {
  try {
    await call();
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    session.emit({
      type: 'node',
      node: {
        id: `notice-${randomUUID()}`,
        kind: 'notice',
        parentId: null,
        createdAt: Date.now(),
        level: 'error',
        text,
      },
    });
    if (session.info.status === 'running' || session.info.status === 'awaiting') {
      session.emit({ type: 'session', patch: { status: 'idle', compacting: null } });
    }
  }
}
