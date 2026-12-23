import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addProject, createWorld, startOuid, until } from '../harness/ouid';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { openWindow } from '../harness/window';
import { chatsOf } from '../follows/chats';

interface Snapshot {
  nodes: Array<{ kind: string; status?: string; text?: string; images?: Record<string, string> }>;
}

const dataUrl = (bytes: string) => `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;

describe('images a reply shows', () => {
  test('are kept as they were when the reply finished, one copy per content, until no chat shows them', async () => {
    const world = createWorld();
    const ouid = await startOuid(world);
    const project = await addProject(ouid);
    openWindow(ouid);
    const agent = await fakeAcpAgent(ouid);
    const chats = chatsOf(ouid, agent, project);
    const shots = path.join(world.root, 'shots');
    fs.mkdirSync(shots);
    const shot = (name: string, bytes: string) => {
      fs.writeFileSync(path.join(shots, name), bytes);
      return path.join(shots, name);
    };

    const show = async (id: string, file: string, says = `$ echo '![shot](${file})'`) => {
      await chats.start(id, { label: id });
      await ouid.call('chat:prompt', id, { text: `Show it.\n${says}\n#done` }, 'auto');
      const reply = await until(`${id}'s reply keeps its image`, async () =>
        (await ouid.call<Snapshot>('chat:snapshot', id)).nodes.find(
          (node) => node.kind === 'assistant_message' && node.images,
        ),
      );
      expect(Object.keys(reply.images!)).toEqual([file]);
      return reply.images![file];
    };
    const kept = (id: string, name: string) => ouid.call<string | null>('chat:kept-image', id, name);

    const first = shot('first.png', 'first');
    const firstKept = await show('pty-one', first);
    expect(await kept('pty-one', firstKept)).toBe(dataUrl('first'));
    shot('first.png', 'overwritten');
    expect(await kept('pty-one', firstKept)).toBe(dataUrl('first'));
    expect(await ouid.call('chat:local-image', 'pty-one', first)).toBe(dataUrl('overwritten'));
    expect(await kept('pty-one', '../first.png')).toBeNull();

    expect(await show('pty-two', shot('again.png', 'first'))).toBe(firstKept);
    const other = shot('other.png', 'other');
    const otherKept = await show(
      'pty-three',
      other,
      `$ printf '%s\\n\\n[ref]: %s\\n' '![shot][ref] and, as code, \`![code](${first})\`' '${other}'`,
    );
    expect(otherKept).not.toBe(firstKept);

    // A copy kept within the last minute may belong to a reply not saved yet, so it is never discarded then.
    // Stopping a chat saves it; the copies are then aged past that minute.
    for (const id of ['pty-one', 'pty-two', 'pty-three']) await ouid.call('chat:stop', id);
    const aged = new Date(Date.now() - 120_000);
    for (const name of [firstKept, otherKept])
      fs.utimesSync(path.join(world.userData, 'chat-images', name), aged, aged);
    for (const id of ['pty-one', 'pty-three']) {
      await ouid.call('chat:trash', id);
      await ouid.call('trash:purge-chat', id);
    }
    expect(await kept('pty-two', firstKept)).toBe(dataUrl('first'));
    expect(await kept('pty-two', otherKept)).toBeNull();
  });
});
