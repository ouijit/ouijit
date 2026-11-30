import type { WakeNote } from './model';

/** Most kept for one conversation; past that the oldest go, and it is told how many. */
const MAX_HELD = 50;

/**
 * What has to still be so for a message to be worth delivering, in a form
 * that outlives the process: a turn still over, a request still pending.
 */
export type Check = { idle: string } | { request: { session: string; id: string } } | { ask: string };

export interface Held {
  text: string;
  note: WakeNote;
  /** Dropped rather than delivered late once it no longer holds. */
  check?: Check;
}

interface Box {
  messages: Held[];
  dropped: number;
}

export type Saved = Record<string, Box>;

export interface MailboxTarget {
  /** Gone for good: what was held for it is dropped. */
  exists: (id: string) => boolean;
  /** Running and between turns. */
  ready: (id: string) => boolean;
  /** Not ready: start it, or start it again if its agent has died, and call `deliver` once it is ready. */
  wake: (id: string) => void;
  /** Throws when the message did not get through, so it is kept for the next try. */
  send: (id: string, text: string, notes: WakeNote[]) => Promise<void>;
  isCurrent: (check: Check) => boolean;
  /** Called with every change, so what is held is there again after a restart. */
  save: (saved: Saved) => void;
  log: (message: string, data: Record<string, unknown>) => void;
}

/**
 * What Chat is told, held per conversation until it can take it: a
 * conversation in a turn gets everything that arrived meanwhile in one
 * message once it is free, so a burst costs one turn, and one not running is
 * started to take it. A message leaves only once it has been sent.
 */
export class Mailbox {
  private readonly boxes = new Map<string, Box>();
  private readonly sending = new Set<string>();

  constructor(private readonly target: MailboxTarget) {}

  /** What a previous process held, delivered as each conversation can take it. */
  async restore(saved: Saved): Promise<void> {
    for (const [id, box] of Object.entries(saved)) {
      if (box.messages.length === 0 && box.dropped === 0) continue;
      this.boxes.set(id, { messages: [...box.messages], dropped: box.dropped });
      this.target.log('restored', { id, count: box.messages.length });
    }
    await Promise.all([...this.boxes.keys()].map((id) => this.deliver(id)));
  }

  async post(id: string, text: string, note: WakeNote, check?: Check): Promise<void> {
    const box = this.boxes.get(id) ?? { messages: [], dropped: 0 };
    box.messages.push({ text, note, ...(check && { check }) });
    this.target.log('posted', { id, note: note.text });
    if (box.messages.length > MAX_HELD) {
      const over = box.messages.splice(0, box.messages.length - MAX_HELD);
      box.dropped += over.length;
      this.target.log('dropped, too many held', { id, count: over.length });
    }
    this.boxes.set(id, box);
    this.save();
    await this.deliver(id);
  }

  /** Call when a conversation may have become ready. */
  async deliver(id: string): Promise<void> {
    const box = this.boxes.get(id);
    if (!box || this.sending.has(id)) return;
    if (!this.target.exists(id)) {
      this.boxes.delete(id);
      this.save();
      this.target.log('dropped, conversation gone', { id, count: box.messages.length });
      return;
    }
    const stale = box.messages.filter((message) => message.check && !this.target.isCurrent(message.check));
    if (stale.length > 0) {
      box.messages = box.messages.filter((message) => !stale.includes(message));
      for (const message of stale) this.target.log('dropped, no longer so', { id, note: message.note.text });
      this.save();
    }
    if (box.messages.length === 0 && box.dropped === 0) {
      this.boxes.delete(id);
      this.save();
      return;
    }
    if (!this.target.ready(id)) {
      this.target.log('held until free', { id, count: box.messages.length });
      this.target.wake(id);
      return;
    }
    const sent = [...box.messages];
    const dropped = box.dropped;
    this.sending.add(id);
    try {
      await this.target.send(
        id,
        letter(sent, dropped),
        sent.map((m) => m.note),
      );
    } catch (error) {
      this.target.log('not delivered, kept', { id, count: sent.length, error: String(error) });
      // An agent that died takes nothing until it is started again.
      this.target.wake(id);
      return;
    } finally {
      this.sending.delete(id);
    }
    box.messages = box.messages.filter((message) => !sent.includes(message));
    box.dropped -= dropped;
    if (box.messages.length === 0 && box.dropped === 0) this.boxes.delete(id);
    this.save();
    this.target.log('delivered', { id, count: sent.length });
    // Whatever arrived while that was going out, if the turn it started is already over.
    await this.deliver(id);
  }

  private save(): void {
    this.target.save(Object.fromEntries(this.boxes));
  }
}

function letter(messages: Held[], dropped: number): string {
  const texts = messages.map((m) => m.text);
  if (texts.length === 1 && dropped === 0) return `Ouijit: ${texts[0]}`;
  const earlier = dropped ? `\n- and ${dropped} earlier, no longer kept` : '';
  return `Ouijit: while you were busy or away:\n${texts.map((t) => `- ${t}`).join('\n')}${earlier}`;
}
