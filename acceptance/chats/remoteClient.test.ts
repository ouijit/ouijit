import { describe, expect, test } from 'vitest';
import { addProject, createWorld, startOuid, until } from '../harness/ouid';
import { recordedClaude } from '../harness/recorded';

interface ChatEvent {
  seq: number;
  event: { type: string; node?: { id: string; kind: string; status?: string } };
}

describe('a chat followed from another client', () => {
  test('reads it, waits for its events, answers its approval, and is refused when the chat tries to answer itself', async () => {
    const ouid = await startOuid(createWorld(), { env: recordedClaude('claude') });
    const project = await addProject(ouid);
    const id = 'pty-remote';
    await ouid.call('chat:start', { id, agent: 'claude', projectPath: project, cwd: project, taskId: null });
    const phone = await ouid.tokenFor('pty-phone', true);
    const api = <T>(method: string, route: string, body?: unknown, token = phone) =>
      ouid.request<{ data: T; error?: string }>(method, route, { body, token });

    // A chat card is a terminal to the CLI: listed, with its surface and agent status.
    const listed = await until('the chat is ready', async () =>
      (await api<Array<Record<string, unknown>>>('GET', '/api/terminals')).body.data.find(
        (terminal) => terminal.sessionId === id && terminal.agentStatus === 'ready',
      ),
    );
    expect(listed).toMatchObject({ kind: 'chat', projectPath: project });

    const before = await api<{ seq: number; info: { status: string } }>('GET', `/api/chats/${id}`);
    expect(before.status).toBe(200);
    expect(before.body.data.info.status).toBe('idle');

    const sent = await api('POST', `/api/chats/${id}/messages`, {
      text: 'Create a file named hello.txt containing the single word hi, using your file editing tool. Then reply with exactly: done',
    });
    expect(sent.status).toBe(200);

    let seq = before.body.data.seq;
    let requestId: string | null = null;
    for (let polls = 0; polls < 50 && !requestId; polls++) {
      const page = await api<{ events: ChatEvent[] }>('GET', `/api/chats/${id}?after=${seq}&wait=5`);
      for (const { seq: next, event } of page.body.data.events) {
        seq = next;
        if (event.type === 'node' && event.node?.kind === 'request' && event.node.status === 'pending') {
          requestId = event.node.id;
        }
      }
    }
    expect(requestId).toBeTruthy();
    const pending = await api<{ pending: Array<{ id: string }> }>('GET', `/api/chats/${id}`);
    expect(pending.body.data.pending.map((request) => request.id)).toEqual([requestId]);

    const self = await ouid.tokenFor(id, true);
    expect((await api('POST', `/api/chats/${id}/requests/${requestId}`, { option: 'allow' }, self)).status).toBe(403);
    expect((await api('POST', `/api/chats/${id}/requests/${requestId}`, { option: 'allow' })).status).toBe(200);
    expect((await api('POST', `/api/chats/${id}/requests/${requestId}`, { option: 'allow' })).status).toBe(409);

    const after = await until('the agent finished', async () => {
      const read = await api<{ info: { status: string }; text: string; pending: unknown[] }>('GET', `/api/chats/${id}`);
      return read.body.data.info.status === 'idle' && /done/i.test(read.body.data.text) && read.body.data;
    });
    expect(after.pending).toEqual([]);
  });
});
