import { beforeAll, expect, test } from 'vitest';
import { homeChatState } from '../../../chat/homeChat';
import { chatHost } from '../../../chat/host';
import { findChat } from '../../../chat/lookup';
import type { ChatRole } from '../../../chat/model';
import { HOME_CHAT_ID_PREFIX } from '../../../chat/preferences';
import { _resetCacheForTesting, getChatRepo } from '../../../db';

const project = '/listed';
/** Reading this node, in SQL or out of it, throws. */
const UNREADABLE = 'not json';

beforeAll(() => _resetCacheForTesting());

const said = (createdAt: number, text: string, extra = {}) =>
  JSON.stringify({
    kind: 'user_message',
    parentId: null,
    createdAt,
    text,
    attachments: [],
    delivery: 'prompt',
    ...extra,
  });
const replied = (createdAt: number) =>
  JSON.stringify({ kind: 'assistant_message', parentId: null, createdAt, text: 'done', status: 'completed' });

function stored(id: string, bodies: string[], { role = 'card' as ChatRole, taskId = null as number | null } = {}) {
  const at = new Date(1_000).toISOString();
  const nodes = bodies.map((body, position) => ({ nodeId: `n${position}`, position, body }));
  getChatRepo().save(
    {
      id,
      project_path: project,
      task_id: taskId,
      cwd: project,
      worktree_path: null,
      agent: 'claude',
      agent_session_id: null,
      sandbox: null,
      role,
      info: JSON.stringify({ id, label: id, projectPath: project }),
      seq: 0,
      created_at: at,
      updated_at: at,
    },
    // Written last to first, so only their positions say what order they are in.
    nodes.reverse(),
    [],
  );
}

test("a project's chats are listed by the first thing a person asked, reading no further into the transcript", () => {
  stored('pty-long', [said(1, 'Fix the build'), UNREADABLE, said(3, 'And the tests')], { taskId: 7 });
  stored('pty-woken-first', [said(1, 'A task moved', { wake: true }), replied(2), said(3, 'Go on'), UNREADABLE]);
  stored('pty-only-woken', [said(1, 'A task moved', { wake: true }), replied(2)]);
  stored('pty-empty', []);

  const listed = chatHost.cardChats(project).map(({ id, taskId, firstMessage }) => ({ id, taskId, firstMessage }));
  expect(listed.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
    { id: 'pty-long', taskId: 7, firstMessage: 'Fix the build' },
    { id: 'pty-woken-first', taskId: null, firstMessage: 'Go on' },
  ]);
});

test("Chat's conversations are listed by their latest message, reading back no further than it", async () => {
  stored(`${HOME_CHAT_ID_PREFIX}a`, [UNREADABLE, said(20_000, 'Earlier'), replied(21_000)], { role: 'home' });
  stored(`${HOME_CHAT_ID_PREFIX}b`, [UNREADABLE, said(30_000, 'Later', { wake: true })], { role: 'home' });

  const { chats } = await homeChatState();
  expect(chats.map(({ id, activeAt }) => [id, activeAt])).toEqual([
    [`${HOME_CHAT_ID_PREFIX}b`, 30_000],
    [`${HOME_CHAT_ID_PREFIX}a`, 20_000],
  ]);
});

test("a stored chat's details are read without its transcript", async () => {
  stored('pty-details', [UNREADABLE]);
  expect(await findChat('pty-details')).toMatchObject({ id: 'pty-details', label: 'pty-details' });
  expect(await findChat('pty-nobody')).toBeNull();
});
