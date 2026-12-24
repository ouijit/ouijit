import { test, expect, beforeAll } from 'vitest';
import {
  _resetHomeChatForTesting,
  homeChatState,
  pinHomeChat,
  restoreHomeChat,
  setPinnedHomeChats,
  trashHomeChat,
  unpinHomeChat,
} from '../../../chat/homeChat';
import { _resetCacheForTesting, getChatRepo, setGlobalSetting } from '../../../db';
import { HOME_CHAT_ID_PREFIX, HOME_CHAT_SETTING_KEYS, UNTITLED_CHAT } from '../../../chat/preferences';

beforeAll(() => {
  _resetCacheForTesting();
});

/** A conversation as stored: started at `started`, with a message sent to it at each of `turns`. */
function stored(name: string, started: number, turns: number[], { wake = false, label = name } = {}): string {
  const id = `${HOME_CHAT_ID_PREFIX}${name}`;
  const at = new Date(started).toISOString();
  getChatRepo().save(
    {
      id,
      project_path: '/chat',
      task_id: null,
      cwd: '/chat',
      worktree_path: null,
      agent: 'claude',
      agent_session_id: null,
      sandbox: null,
      role: 'home',
      info: JSON.stringify({ label }),
      seq: 0,
      created_at: at,
      updated_at: at,
    },
    turns.map((createdAt, position) => ({
      nodeId: `${name}-${position}`,
      position,
      body: JSON.stringify({
        id: `${name}-${position}`,
        kind: 'user_message',
        parentId: null,
        createdAt,
        text: 'go',
        attachments: [],
        delivery: 'prompt',
        ...(wake && position === turns.length - 1 && { wake: true }),
      }),
    })),
    [],
  );
  return id;
}

test("Chat's conversations list most recently active first, so one still going does not sink as new ones start", async () => {
  stored('long-running', 1_000, [1_000, 50_000], { wake: true });
  stored('newest, quiet', 40_000, [40_000]);
  stored('middle', 20_000, [20_000, 30_000]);
  stored('never used', 10_000, []);

  const { chats } = await homeChatState();
  // A wake counts as activity; one never sent a message ranks by when it started.
  expect(chats.map((chat) => chat.title)).toEqual(['long-running', 'newest, quiet', 'middle', 'never used']);
});

test('pins keep the order they were given through trash and restore, and an untitled chat is listed while open or pinned', async () => {
  for (const row of getChatRepo().listHome()) getChatRepo().delete(row.id);
  const [first, second, third] = ['first', 'second', 'third'].map((name, at) => stored(name, at * 1_000, []));
  const draft = stored('draft', 4_000, [], { label: UNTITLED_CHAT });
  const open = stored('open', 5_000, [], { label: UNTITLED_CHAT });
  await setGlobalSetting(HOME_CHAT_SETTING_KEYS.current, open);
  _resetHomeChatForTesting();

  const listed = (state: { chats: { id: string }[] }) => state.chats.map((chat) => chat.id);
  const initial = await homeChatState();
  expect(initial.pinnedIds).toEqual([]);
  expect(listed(initial)).toEqual([open, third, second, first]);

  await pinHomeChat(third);
  await pinHomeChat(first);
  expect((await pinHomeChat(third)).pinnedIds).toEqual([third, first]);
  await expect(pinHomeChat(`${HOME_CHAT_ID_PREFIX}nobody`)).rejects.toThrow();
  const reordered = await setPinnedHomeChats([first, `${HOME_CHAT_ID_PREFIX}nobody`, second, third, first]);
  expect(reordered.pinnedIds).toEqual([first, second, third]);

  // Nothing takes a deleted pin's place, and restoring it does not pin it again.
  expect((await trashHomeChat(second)).pinnedIds).toEqual([first, third]);
  const restored = await restoreHomeChat(second);
  expect(restored.pinnedIds).toEqual([first, third]);
  expect(listed(restored)).toContain(second);

  expect((await unpinHomeChat(first)).pinnedIds).toEqual([third]);
  const pinnedDraft = await pinHomeChat(draft);
  expect(pinnedDraft.pinnedIds).toEqual([third, draft]);
  expect(listed(pinnedDraft)).toEqual([open, draft, third, second, first]);
});
