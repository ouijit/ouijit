import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { addProject, createWorld, ouidBin, repoRoot, startOuid, until, type Ouid } from '../harness/ouid';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { readUntil } from '../chats/read';
import { watch, type Terminal } from '../terminals/terminal';
import { setAccess, startTask, type StartedTask } from './sessions';

function nonoInstalled(): boolean {
  const resources = [
    process.env.OUID_RESOURCES,
    path.join(path.dirname(fs.realpathSync(ouidBin)), '..', 'resources'),
    path.join(repoRoot, 'resources'),
  ];
  return (
    resources.some((dir) => dir && fs.existsSync(path.join(dir, 'bin', 'nono'))) ||
    spawnSync('which', ['nono']).status === 0
  );
}

let ouid: Ouid;
let project: string;
let task: StartedTask;
let secret: string;
let step = 0;

/** Runs `line` in the terminal and resolves with its exit status; the marker is arithmetic so the echoed input never matches it. */
async function run(terminal: Terminal, line: string): Promise<number> {
  const mark = ++step;
  terminal.write(`${line}; echo "status-$((${mark} + 0))-$?"`);
  const [, status] = await terminal.waitFor(new RegExp(`status-${mark}-(\\d+)`), 30_000);
  return Number(status);
}

const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' }).stdout.trim();

describe.skipIf(!nonoInstalled())('the nono sandbox', () => {
  beforeAll(async () => {
    const world = createWorld({ outsideTmp: true });
    // nono's Node runtime grants ~/.nvm, and this world's HOME is not the one Node is installed in.
    const nodeBin = path.join(world.home, '.nvm', 'versions', 'node', process.version, 'bin');
    fs.mkdirSync(nodeBin, { recursive: true });
    fs.copyFileSync(process.execPath, path.join(nodeBin, 'node'), fs.constants.COPYFILE_FICLONE);
    ouid = await startOuid(world, { env: { PATH: `${nodeBin}:${process.env.PATH}` } });
    project = await addProject(ouid);
    const other = await addProject(ouid, 'other');
    secret = path.join(other, 'secret.txt');
    fs.writeFileSync(secret, 'the other project keeps this\n');
    task = await startTask(ouid, project, 'Fix auth');
  });

  test("a task terminal writes its worktree and commits to its own branch, sees nothing it was not granted, and reaches ouid at its project's CLI access", async () => {
    const spawned = await ouid.call<{ success: boolean; ptyId?: string; error?: string }>('pty:spawn', {
      cwd: task.worktreePath,
      projectPath: project,
      taskId: task.taskNumber,
      worktreePath: task.worktreePath,
      cols: 200,
      rows: 50,
      sandbox: 'nono',
    });
    expect(spawned).toMatchObject({ success: true });
    expect(await ouid.call('sandbox:status', project)).toContainEqual({
      providerId: 'nono',
      available: true,
      detail: 'Ready',
    });
    const terminal = watch(ouid, spawned.ptyId!);

    expect(await run(terminal, 'printf mine > inside.txt')).toBe(0);
    expect(fs.readFileSync(path.join(task.worktreePath, 'inside.txt'), 'utf8')).toBe('mine');
    const outside = path.join(ouid.world.root, 'outside.txt');
    expect(await run(terminal, `printf theirs > ${outside}`)).not.toBe(0);
    expect(fs.existsSync(outside)).toBe(false);
    expect(await run(terminal, `cat ${secret}`)).not.toBe(0);
    expect(terminal.output()).not.toContain('the other project keeps this');

    const commit = 'git add inside.txt && git -c user.name=Agent -c user.email=agent@example.com commit -qm sandboxed';
    expect(await run(terminal, commit)).toBe(0);
    expect(git(project, 'log', '-1', '--format=%s', task.branch)).toBe('sandboxed');
    const main = git(project, 'rev-parse', 'main');
    expect(await run(terminal, 'git update-ref refs/heads/main HEAD')).not.toBe(0);
    expect(git(project, 'rev-parse', 'main')).toBe(main);

    expect(await run(terminal, `ouijit task get ${task.taskNumber} > got.json`)).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(task.worktreePath, 'got.json'), 'utf8'))).toMatchObject({
      taskNumber: task.taskNumber,
    });
    expect(await run(terminal, `ouijit task set-description ${task.taskNumber} 'From inside'`)).not.toBe(0);
    expect(terminal.output()).toMatch(/Forbidden/);
    await setAccess(ouid, project, 'own-task');
    expect(await run(terminal, `ouijit task set-description ${task.taskNumber} 'From inside'`)).toBe(0);
    expect(await ouid.run(['task', 'get', String(task.taskNumber), '--project', project])).toMatchObject({
      prompt: 'From inside',
    });
    await setAccess(ouid, project, 'view');
  });

  test('a start hook set to run in the sandbox runs its command there, as the window starts it', async () => {
    const hookOut = path.join(ouid.world.root, 'hook-outside.txt');
    const command = `printf hooked > hook.txt; printf escaped > ${hookOut}; ouijit task get ${task.taskNumber} > hook-task.json`;
    await ouid.run([
      'hook',
      'set',
      'start',
      '--name',
      'Agent',
      '--command',
      command,
      '--sandbox',
      'nono',
      '--project',
      project,
    ]);
    const hook = await ouid.run<{ command: string; sandbox: string }>(['hook', 'get', 'start', '--project', project]);
    expect(hook.sandbox).toBe('nono');

    const spawned = await ouid.call<{ success: boolean; ptyId?: string; error?: string }>('pty:spawn', {
      cwd: task.worktreePath,
      projectPath: project,
      taskId: task.taskNumber,
      worktreePath: task.worktreePath,
      command: hook.command,
      sandbox: hook.sandbox,
    });
    expect(spawned).toMatchObject({ success: true });

    const taskFile = path.join(task.worktreePath, 'hook-task.json');
    await until(
      'the hook has run',
      () => fs.existsSync(taskFile) && fs.readFileSync(taskFile, 'utf8').includes('}'),
      30_000,
    );
    expect(fs.readFileSync(path.join(task.worktreePath, 'hook.txt'), 'utf8')).toBe('hooked');
    expect(fs.existsSync(hookOut)).toBe(false);
    expect(JSON.parse(fs.readFileSync(taskFile, 'utf8'))).toMatchObject({ taskNumber: task.taskNumber });
  });

  test("a task's chat agent writes only its worktree, and Chat reads every project but changes none", async () => {
    await fakeAcpAgent(ouid);
    const turn = async (id: string, ...commands: string[]) => {
      await ouid.run(['chat', 'send', id, ['Run these:', ...commands.map((c) => `$ ${c}`), '#done'].join('\n')]);
      const read = await readUntil(
        ouid,
        id,
        `${id} replies`,
        (r) => r.info.status === 'idle' && /reply 1/.test(r.text),
      );
      return read.text;
    };

    const taskChat = 'pty-nono-task-chat';
    await ouid.call('chat:start', {
      id: taskChat,
      agent: 'acp',
      projectPath: project,
      cwd: task.worktreePath,
      worktreePath: task.worktreePath,
      taskId: task.taskNumber,
      sandbox: 'nono',
      eager: true,
    });
    const chatOut = path.join(ouid.world.root, 'chat-outside.txt');
    const taskReply = await turn(
      taskChat,
      'printf chatted > chat.txt',
      `printf escaped > ${chatOut}`,
      `cat ${secret}`,
      `ouijit task get ${task.taskNumber}`,
    );
    expect(fs.readFileSync(path.join(task.worktreePath, 'chat.txt'), 'utf8')).toBe('chatted');
    expect(fs.existsSync(chatOut)).toBe(false);
    expect(taskReply).not.toContain('the other project keeps this');
    expect(taskReply).toContain(`"taskNumber": ${task.taskNumber}`);

    await ouid.call('settings:set-global', 'homeChat:agent', 'acp');
    await ouid.call('settings:set-global', 'homeChat:sandbox', 'nono');
    const chat = (await ouid.call<{ info: { id: string } }>('homeChat:start')).info.id;
    const intoProject = path.join(path.dirname(secret), 'from-chat.txt');
    const chatReply = await turn(chat, `cat ${secret}`, `printf x > ${intoProject}`, `ls ${task.worktreePath}`);
    expect(chatReply).toContain('the other project keeps this');
    expect(fs.existsSync(intoProject)).toBe(false);
    expect(chatReply).toContain('chat.txt');
  });
});
