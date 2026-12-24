import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect, enterProject } from './fixtures';

interface Session {
  sessionId: string;
  taskNumber: number | null;
  agentStatus: 'thinking' | 'ready' | null;
}

test('a task runs an agent from its start hook, its edit shows in the diff, and it goes to review', async ({
  appPage,
  cli,
  testRepo,
}) => {
  test.setTimeout(90_000);
  const project = { project: testRepo.repoPath };
  await enterProject(appPage, testRepo.repoPath);
  await appPage.evaluate(
    (rp: string) =>
      window.api.hooks.save(rp, {
        id: 'start',
        type: 'start',
        name: 'Agent',
        command: 'claude "$OUIJIT_TASK_DESCRIPTION"',
      }),
    testRepo.repoPath,
  );

  const { task } = await cli<{ task: { taskNumber: number } }>(
    `task create "Stub it" --prompt "write the stub file"`,
    project,
  );
  await cli(`task start ${task.taskNumber} --run-hook`, project);

  const { worktreePath } = await cli<{ worktreePath: string }>(`task get ${task.taskNumber}`, project);
  const finishTurn = path.join(worktreePath, '.finish-turn');

  let sessionId = '';
  const session = async () => {
    const sessions = await cli<Session[]>('session list');
    const found = sessions.find((s) => s.taskNumber === task.taskNumber);
    sessionId = found?.sessionId ?? '';
    return found;
  };
  const screen = async () => (await cli<{ text: string }>(`session read ${sessionId}`)).text;
  await expect.poll(async () => (await session())?.sessionId, { timeout: 15_000 }).toBeTruthy();

  // The hook's prompt makes a turn: thinking while it works, ready once it answers.
  await expect.poll(screen, { timeout: 15_000 }).toContain('STUB_AGENT_READY');
  await expect.poll(async () => (await session())?.agentStatus, { timeout: 10_000 }).toBe('thinking');
  fs.writeFileSync(finishTurn, '');
  await expect.poll(async () => (await session())?.agentStatus, { timeout: 10_000 }).toBe('ready');
  await expect.poll(screen).toContain('heard 1 line(s): write the stub file');

  // Typed into the terminal: Shift+Enter breaks the line rather than sending it.
  await appPage
    .locator('.kanban-card', { hasText: 'Stub it' })
    .locator('div.flex-row', { hasText: '─' })
    .first()
    .click();
  const xterm = appPage.locator(`[data-pty-id="${sessionId}"] .terminal-xterm-container`);
  await xterm.click();
  await appPage.keyboard.type('stub-');
  await appPage.keyboard.press('Shift+Enter');
  await appPage.keyboard.type('done');
  await appPage.keyboard.press('Enter');
  await expect.poll(async () => (await session())?.agentStatus, { timeout: 10_000 }).toBe('thinking');
  fs.writeFileSync(finishTurn, '');
  await expect.poll(screen, { timeout: 10_000 }).toContain('heard 2 line(s): stub- | done');
  await expect.poll(async () => (await session())?.agentStatus, { timeout: 10_000 }).toBe('ready');

  await appPage.keyboard.press('Control+c');
  await expect.poll(screen).toContain('STUB_AGENT_EXITED');

  await cli(`diff open ${sessionId}`);
  await expect(appPage.locator('.diff-card[data-path="stub-agent.md"]')).toBeVisible({ timeout: 15_000 });

  await cli(`task set-status ${task.taskNumber} in_review --skip-hook`, project);
  await expect
    .poll(async () => (await cli<{ status: string }>(`task get ${task.taskNumber}`, project)).status)
    .toBe('in_review');
});
