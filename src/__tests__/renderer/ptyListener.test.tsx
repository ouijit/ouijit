import { expect, test } from 'vitest';
import { spawnListening } from '../../components/terminal/ptyListener';

test('output and an exit that come before the reply naming the terminal are held, then handed on in order ahead of what follows', async () => {
  const data = new Map<string, (chunk: string) => void>();
  const exit = new Map<string, (code: number, killed: boolean) => void>();
  let fail = false;
  Object.assign(window.api.pty, {
    onData: (id: string, heard: (chunk: string) => void) => (data.set(id, heard), () => data.delete(id)),
    onExit: (id: string, heard: (code: number, killed: boolean) => void) => (
      exit.set(id, heard),
      () => exit.delete(id)
    ),
    spawn: async ({ ptyId }: { ptyId: string }) => {
      data.get(ptyId)!('early');
      return fail ? { success: false, error: 'no' } : { success: true, ptyId };
    },
  });

  const { result, listener } = await spawnListening({ cwd: '/p', projectPath: '/p' });
  const ptyId = result.ptyId!;
  const heard: unknown[] = [];
  listener.handTo({ onData: (chunk) => heard.push(chunk), onExit: (...how) => heard.push(how) });
  expect(heard).toEqual([]);
  data.get(ptyId)!('meanwhile');
  exit.get(ptyId)!(0, false);
  await expect.poll(() => heard).toEqual(['early', 'meanwhile', [0, false]]);
  data.get(ptyId)!('live');
  expect(heard.at(-1)).toBe('live');
  listener.stop();
  expect(data.size + exit.size).toBe(0);

  fail = true;
  await spawnListening({ cwd: '/p', projectPath: '/p', ptyId: 'pty-given' });
  expect(data.size + exit.size).toBe(0);
});
