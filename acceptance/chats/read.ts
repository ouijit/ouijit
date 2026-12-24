import { until, type Ouid } from '../harness/ouid';

export interface ChatRead {
  info: {
    id: string;
    status: string;
    agent: string;
    background?: Array<{ id: string; kind: string; description?: string }>;
  };
  seq: number;
  text: string;
  unread: Array<{ id: string; text: string; delivery: 'steer' | 'queued' }>;
  pending: Array<{ id: string; title: string; options: Array<{ id: string; kind?: string }> }>;
}

export const readChat = (ouid: Ouid, id: string) => ouid.run<ChatRead>(['chat', 'read', id]);

export const said = (text: string) => text.match(/msg-\d+|reply \d+/g) ?? [];

/** Reads the chat until `done` holds, allowing whatever the agent asks along the way. */
export async function readUntil(
  ouid: Ouid,
  id: string,
  what: string,
  done: (read: ChatRead) => boolean,
): Promise<ChatRead> {
  return until(
    what,
    async () => {
      const read = await readChat(ouid, id);
      for (const request of read.pending) {
        const allow = request.options.find((option) => option.kind === 'allow_once') ?? request.options[0];
        await ouid.run(['chat', 'answer', id, request.id, '--option', allow.id]);
      }
      return done(read) && read;
    },
    30_000,
  );
}
