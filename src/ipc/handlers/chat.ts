import { installAskNodes } from '../../chat/askNodes';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BrowserWindow, shell } from 'electron';
import { typedHandle, typedPush } from '../helpers';
import { chatHost } from '../../chat/host';
import { requireTask } from '../../sessions';
import { getDriver } from '../../chat/drivers';
import { readImageDataUrl } from '../../markdownImages';
import {
  homeChatDir,
  homeChatState,
  installHomeChat,
  newHomeChat,
  onHomeChatChange,
  renameHomeChat,
  restoreHomeChat,
  reconfigureHomeChats,
  restartHomeChat,
  startHomeChat,
  switchHomeChat,
  trashHomeChat,
} from '../../chat/homeChat';
import { listTrash, purgeChat, purgeTrash } from '../../trash';
import { purgeTask } from '../../taskTrash';
import {
  answered,
  describeSession,
  follow,
  installHomeChatWakes,
  onChatWanted,
  sessionName,
  sessionSubject,
  taskSubject,
  unfollow,
  wakeFollower,
} from '../../chat/wake';
import { dropDecisionsFrom } from '../../decisions';

export function registerChatHandlers(mainWindow: BrowserWindow): void {
  chatHost.subscribe((sessionId, event) => typedPush(mainWindow, 'chat:event', sessionId, event));
  onChatWanted((sessionId) => typedPush(mainWindow, 'chat:wanted', sessionId));

  typedHandle('chat:probe', (agent) => getDriver(agent).probe());
  // Only Chat's own module makes one of its conversations: the role is what grants its reach.
  typedHandle('chat:start', async ({ role: _role, ...options }) => {
    await requireTask(options.projectPath, options.taskId);
    return chatHost.start(options);
  });
  typedHandle('chat:snapshot', (id) => chatHost.snapshot(id));
  typedHandle('chat:list-live', () => chatHost.list());
  typedHandle('chat:since', (id, seq) => chatHost.since(id, seq));
  typedHandle('chat:latest-for-task', (projectPath, taskId) => chatHost.latestForTask(projectPath, taskId));
  typedHandle('chat:card-chats', (projectPath) => chatHost.cardChats(projectPath));
  typedHandle('chat:prompt', async (id, input, delivery) => {
    const info = chatHost.snapshot(id)?.info;
    // Sent by the app rather than typed, it is the first message of whoever opened the chat or started its task.
    const opener = !input.typed && info ? chatHost.openerOf(id, info.projectPath, info.taskId) : null;
    const messageId = await chatHost.prompt(id, opener ? { ...input, from: opener, quiet: true } : input, delivery);
    if (input.typed) void userTookOver(id, input.text);
    return messageId;
  });
  typedHandle('chat:answer', (id, requestId, answer) => {
    const ok = chatHost.answer(id, requestId, answer);
    if (ok) void answered(null, id, requestId, answer);
    return ok;
  });
  typedHandle('chat:interrupt', (id) => chatHost.interrupt(id));
  typedHandle('chat:attachment-preview', (file) => (path.isAbsolute(file) ? readImageDataUrl(file) : null));
  typedHandle('chat:attachment-size', async (file) => {
    if (!path.isAbsolute(file)) return null;
    const stat = await fs.promises.stat(file).catch(() => null);
    return stat?.isFile() ? stat.size : null;
  });
  typedHandle('chat:set-model', (id, model) => chatHost.setModel(id, model));
  typedHandle('chat:set-effort', (id, effort) => chatHost.setEffort(id, effort));
  typedHandle('chat:set-mode', (id, mode) => chatHost.setMode(id, mode));
  typedHandle('chat:rewind', (id, userMessageId) => chatHost.rewind(id, userMessageId));
  typedHandle('chat:compact', (id) => chatHost.compact(id));
  typedHandle('chat:mcp', async (id, action) => {
    const page = await chatHost.mcp(id, action);
    if (page && /^https?:\/\//i.test(page)) await shell.openExternal(page);
  });
  typedHandle('chat:stopBackground', (id, taskId) => chatHost.stopBackground(id, taskId));
  typedHandle('chat:backgroundOutput', (id, taskId) => chatHost.backgroundOutput(id, taskId));
  typedHandle('chat:fork', async (id) => {
    const info = chatHost.snapshot(id)?.info;
    await requireTask(info?.projectPath, info?.taskId);
    return chatHost.fork(id);
  });
  typedHandle('chat:stop', (id) => chatHost.stop(id));
  typedHandle('chat:unfollow', (subject) => unfollow(subject));
  typedHandle('chat:trash', (id) => chatHost.trashProjectChat(id));
  typedHandle('chat:restore', (id) => chatHost.restoreProjectChat(id));
  installHomeChatWakes();
  installAskNodes();
  installHomeChat();
  onHomeChatChange((state) => typedPush(mainWindow, 'homeChat:changed', state));
  typedHandle('homeChat:start', () => startHomeChat({ eager: true }));
  typedHandle('homeChat:new', (id) => newHomeChat(id));
  typedHandle('homeChat:switch', (id) => switchHomeChat(id));
  typedHandle('homeChat:list', () => homeChatState());
  typedHandle('homeChat:dir', () => homeChatDir());
  typedHandle('homeChat:rename', (id, title) => renameHomeChat(id, title));
  typedHandle('homeChat:delete', async (id) => {
    await dropDecisionsFrom(id);
    return trashHomeChat(id);
  });
  typedHandle('homeChat:restore', (id) => restoreHomeChat(id));
  typedHandle('trash:list', () => listTrash());
  typedHandle('trash:purge-task', (projectPath, taskNumber) =>
    purgeTask(projectPath, taskNumber, { deleteBranch: true }),
  );
  typedHandle('trash:purge-chat', (id) => purgeChat(id));
  typedHandle('trash:empty', () => purgeTrash({ all: true }));
  typedHandle('homeChat:wake', (event, text, note, about) =>
    wakeFollower(event, text, { kind: 'event', text: note }, about ? taskSubject(about) : null),
  );
  typedHandle('homeChat:restart', () => restartHomeChat());
  typedHandle('homeChat:reconfigure', () => reconfigureHomeChats());
}

/** A message the user typed sets the chat work, so whoever followed it hears that, once. */
async function userTookOver(id: string, text: string): Promise<void> {
  const info = chatHost.snapshot(id)?.info;
  if (!info) return;
  const [who, name] = await Promise.all([describeSession(info), sessionName(info)]);
  follow(null, sessionSubject(id), {
    text: `the user told ${who} "${text}" and has taken it over. You won't hear from it again unless you message it.`,
    note: { kind: 'decision', text: `You told ${name}: ${clip(text)}` },
  });
}

function clip(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
