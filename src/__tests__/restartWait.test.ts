import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';
import { describe, expect, test } from 'vitest';
import type { ChatSessionInfo } from '../chat/model';
import { waitForChatsBeforeRestart } from '../restartWait';

type Chat = Pick<ChatSessionInfo, 'id' | 'role' | 'label' | 'status' | 'background'>;

/** Electron's message box: open until a button is picked, or closed as cancelled when its signal aborts. */
function messageBoxes() {
  const shown: { options: MessageBoxOptions; pick: (response: number) => void }[] = [];
  const show = (options: MessageBoxOptions) =>
    new Promise<MessageBoxReturnValue>((resolve) => {
      const pick = (response: number) => resolve({ response, checkboxChecked: false });
      options.signal?.addEventListener('abort', () => pick(options.cancelId ?? 0));
      shown.push({ options, pick });
    });
  return { shown, show, open: () => shown.at(-1)! };
}

function waitFor(check: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const poll = setInterval(() => {
      if (!check()) return;
      clearInterval(poll);
      resolve();
    }, 5);
  });
}

describe('restarting for an update while chats work', () => {
  test('restarts at once with none working, names the ones working and goes ahead when they finish, and Cancel or Restart Now decide otherwise', async () => {
    let chats: Chat[] = [];
    const interrupted: string[] = [];
    const boxes = messageBoxes();
    const wait = () =>
      waitForChatsBeforeRestart({
        list: async () => chats,
        interrupt: async (id) => void interrupted.push(id),
        show: boxes.show,
        pollMs: 10,
      });

    chats = [{ id: 'idle', role: 'card', label: 'Idle', status: 'idle' }];
    expect(await wait()).toBe(true);
    expect(boxes.shown).toHaveLength(0);

    chats = [
      { id: 'a', role: 'card', label: 'Fix auth timeout', status: 'running' },
      { id: 'home', role: 'home', status: 'awaiting' },
      { id: 'idle', role: 'card', label: 'Idle', status: 'idle' },
    ];
    const finishing = wait();
    await waitFor(() => boxes.shown.length === 1);
    expect(boxes.open().options.message).toBe('Waiting for 2 chats to finish…');
    expect(boxes.open().options.detail).toContain('Fix auth timeout\nChat');
    expect(boxes.open().options.detail).not.toContain('Idle');
    expect(boxes.open().options.buttons).toEqual(['Restart Now', 'Cancel']);

    chats = [chats[0], { ...chats[1], status: 'idle' }];
    await waitFor(() => boxes.shown.length === 2);
    expect(boxes.open().options.message).toBe('Waiting for 1 chat to finish…');
    chats = [{ ...chats[0], status: 'idle' }];
    expect(await finishing).toBe(true);
    expect(interrupted).toEqual([]);

    chats = [{ id: 'b', role: 'card', label: 'Long task', status: 'running', background: [] }];
    const cancelled = wait();
    await waitFor(() => boxes.shown.length === 3);
    boxes.open().pick(1);
    expect(await cancelled).toBe(false);
    expect(interrupted).toEqual([]);

    const forced = wait();
    await waitFor(() => boxes.shown.length === 4);
    boxes.open().pick(0);
    expect(await forced).toBe(true);
    expect(interrupted).toEqual(['b']);
  });
});
