import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { _resetCacheForTesting } from '../../db';
import { onPush } from '../../ipc/helpers';
import { machineNews, type MachineLink } from '../../ouid/machines';
import { _resetOrchestrationForTesting, watch } from '../../orchestration/service';
import { applyPatch, emptyPart } from '../../orchestration/patch';
import type {
  OrchestrationMessage,
  OrchestrationPart,
  OrchestrationPatch,
  OrchestrationSnapshot,
} from '../../orchestration/types';

beforeAll(() => _resetCacheForTesting());
afterAll(() => _resetOrchestrationForTesting());

/** Another machine's Overview as its connection answers it: the calls it is sent, and its own part. */
function machine(host: string, theirs: OrchestrationPart | null): MachineLink & { calls: string[] } {
  const calls: string[] = [];
  return {
    host,
    name: host,
    overview: theirs !== null,
    calls,
    call: async (channel, args) => {
      calls.push(`${channel} ${JSON.stringify(args)}`);
      if (channel === 'orchestration:watch') return { parts: [theirs] } satisfies OrchestrationSnapshot;
      if (channel === 'orchestration:renew') return true;
      return undefined;
    },
  };
}

async function until(ok: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('the Overview across machines', () => {
  test('each machine is a part of its own: an older one asks for an update, its automations are named for it, and it is kept as it was while it cannot be reached', async () => {
    let seen: OrchestrationSnapshot = await watch('panel');
    const messages: OrchestrationMessage[] = [];
    onPush((channel, args) => {
      if (channel === 'orchestration:patch') seen = applyPatch(seen, args[0] as OrchestrationPatch) ?? seen;
      if (channel === 'orchestration:message') messages.push(args[0] as OrchestrationMessage);
    });
    const part = (host: string) => seen.parts.find((p) => p.host === host);

    machineNews.emit('linked', machine('old', null));
    await until(() => part('old')?.state === 'older', 'the older machine');

    const theirs: OrchestrationPart = {
      ...emptyPart('local', 'This computer'),
      version: 4,
      automations: [
        {
          key: 'automation:nightly',
          id: 'nightly',
          name: 'Nightly',
          projectPath: null,
          folder: '/home/me/Ouijit/automations/nightly',
          state: 'active',
          next: null,
          last: null,
          needsYou: false,
          failing: false,
          triggers: ['Every day at 2:00'],
          lastSummary: null,
          agent: 'claude',
        },
      ],
      follows: [{ subject: 'automation:nightly', chat: 'pty-there' }],
    };
    const devbox = machine('devbox', theirs);
    machineNews.emit('linked', devbox);
    await until(() => part('devbox')?.state === 'live', 'the machine');
    // One lease of this machine's own, asking only for that machine's part.
    expect(devbox.calls).toHaveLength(1);
    expect(devbox.calls[0]).toMatch(/^orchestration:watch \["machine:[^"]+",true\]$/);
    expect(part('devbox')).toMatchObject({
      name: 'devbox',
      version: 4,
      automations: [{ key: 'automation:devbox:nightly', id: 'nightly' }],
      follows: [{ subject: 'automation:devbox:nightly', chat: 'pty-there' }],
    });

    machineNews.emit('orchestration', 'devbox', 'orchestration:patch', [
      { host: 'local', version: 5, automations: { set: [{ ...theirs.automations[0], state: 'running' }] } },
    ]);
    await until(() => part('devbox')?.automations[0].state === 'running', 'its patch');
    expect(part('devbox')!.automations[0].key).toBe('automation:devbox:nightly');
    machineNews.emit('orchestration', 'devbox', 'orchestration:message', [
      { id: 'm1', from: 'automation:nightly', to: 'pty-there', at: 1 },
    ]);
    await until(() => messages.length > 0, 'its message');
    expect(messages).toEqual([{ id: 'm1', from: 'automation:devbox:nightly', to: 'pty-there', at: 1 }]);

    machineNews.emit('unlinked', 'devbox');
    await until(() => part('devbox')?.state === 'unreachable', 'it going away');
    expect(part('devbox')!.automations.map((a) => a.key)).toEqual(['automation:devbox:nightly']);
    // Nothing it sends while gone is taken, and coming back reads it afresh.
    machineNews.emit('orchestration', 'devbox', 'orchestration:message', [
      { id: 'm2', from: 'automation:nightly', to: 'pty-there', at: 2 },
    ]);
    machineNews.emit('linked', devbox);
    await until(() => part('devbox')?.state === 'live', 'it coming back');
    expect(messages.map((m) => m.id)).toEqual(['m1']);
    expect(devbox.calls.filter((call) => call.startsWith('orchestration:watch'))).toHaveLength(2);
  });
});
