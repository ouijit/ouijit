import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { addProject, createWorld, sleep, startOuid, until, type Ouid } from '../harness/ouid';
import { alive, cliInShell, parentOf, running, spawnTerminal, watch } from './terminal';

interface ActiveSession {
  ptyId: string;
  projectPath: string;
  label: string;
}

interface Reconnect {
  success: boolean;
  bufferedOutput?: string;
}

interface Listed {
  sessionId: string;
  kind: 'terminal' | 'chat';
  label: string;
  projectPath: string;
  agentStatus: string | null;
}

interface MachineSessions {
  agents: number;
  working: number;
  terminals: number;
  waiting: { label: string; projectPath: string; sessionId: string }[];
  sessions: { label: string; projectPath: string; sessionId: string }[];
}

const DIVIDER = 'Ouijit restarted this terminal';

const unique = (name: string) => `${name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const active = (ouid: Ouid) => ouid.call<ActiveSession[]>('pty:get-active-sessions');

function reconnected(ouid: Ouid, id: string, holding: string, timeoutMs?: number): Promise<string> {
  return until(
    `terminal ${id} comes back holding ${holding}`,
    async () => {
      const { success, bufferedOutput } = await ouid.call<Reconnect>('pty:reconnect', id);
      return success && bufferedOutput?.includes(holding) ? bufferedOutput : undefined;
    },
    timeoutMs,
  );
}

/** macOS's own answer to which process it holds responsible for each pid. */
function responsibleFor(dir: string, pids: number[]): number[] {
  const source = path.join(dir, 'responsible.c');
  const binary = path.join(dir, 'responsible');
  fs.writeFileSync(
    source,
    '#include <stdio.h>\n#include <stdlib.h>\n#include <unistd.h>\n' +
      'int responsibility_get_pid_responsible_for_pid(pid_t pid);\n' +
      'int main(int argc, char **argv) { for (int i = 1; i < argc; i++) ' +
      'printf("%d\\n", responsibility_get_pid_responsible_for_pid(atoi(argv[i]))); return 0; }\n',
  );
  execFileSync('cc', ['-o', binary, source]);
  return execFileSync(binary, pids.map(String), { encoding: 'utf8' }).trim().split('\n').map(Number);
}

async function listsItselfFromInside(terminal: ReturnType<typeof watch>, round: string): Promise<void> {
  terminal.write(`${cliInShell} session list | grep -q "$OUIJIT_SESSION_ID" && echo "${round}-$((6 * 7))"`);
  await terminal.waitFor(new RegExp(`${round}-42`));
}

describe('a terminal', () => {
  test('outlives its ouid: the next one reattaches its shell with what it printed meanwhile, its token still works, and killing it ends it with no exit pushed', async () => {
    const world = createWorld();
    const first = await startOuid(world);
    const project = await addProject(first, 'web');
    const mark = unique('mark');
    const terminal = await spawnTerminal(first, { cwd: project, label: 'dev server' });

    terminal.write(`export MARK=${mark}; echo "pid=$(( $$ + 0 ))"`);
    const shell = Number((await terminal.waitFor(/pid=(\d+)/))[1]);
    expect(await first.run<Listed[]>(['session', 'list'])).toEqual([
      expect.objectContaining({ sessionId: terminal.id, kind: 'terminal', label: 'dev server', projectPath: project }),
    ]);
    await listsItselfFromInside(terminal, 'before');

    terminal.write('sleep 2; echo "late-$((2 + 3))-$MARK"');
    await sleep(300);
    await first.stop();
    await sleep(3000);
    expect(alive(shell)).toBe(true);

    const second = await startOuid(world);
    expect(await active(second)).toEqual([
      expect.objectContaining({ ptyId: terminal.id, label: 'dev server', projectPath: project }),
    ]);
    const tail = await reconnected(second, terminal.id, `late-5-${mark}`);
    expect(tail).toContain(`pid=${shell}`);
    expect(tail).not.toContain(DIVIDER);

    const again = watch(second, terminal.id);
    again.write('echo "again-$$-$MARK"');
    await again.waitFor(new RegExp(`again-${shell}-${mark}`));
    await listsItselfFromInside(again, 'after');
    expect((await second.run<Listed[]>(['session', 'list'])).map((s) => s.sessionId)).toEqual([terminal.id]);

    second.send('pty:kill', terminal.id);
    await until('the shell ends', () => !alive(shell));
    expect(await active(second)).toEqual([]);
    expect(await second.run<Listed[]>(['session', 'list'])).toEqual([]);
  }, 60_000);

  test('whose holder dies starts again where it was, its old screen above a divider, whether or not an ouid was running, until its shell exits', async () => {
    const world = createWorld();
    const first = await startOuid(world);
    const project = await addProject(first);
    const terminal = await spawnTerminal(first, { cwd: project, label: 'build' });
    terminal.write('echo "before-$((1 + 1))-$$"');
    const lost = Number((await terminal.waitFor(/before-2-(\d+)/))[1]);

    await first.stop();
    const holder = parentOf(lost);
    expect(holder).not.toBe(first.child.pid);
    process.kill(holder, 'SIGKILL');
    await until('the shell goes with its holder', () => !alive(lost));

    const second = await startOuid(world);
    expect(await reconnected(second, terminal.id, DIVIDER)).toContain('before-2-');
    expect(await active(second)).toEqual([expect.objectContaining({ ptyId: terminal.id, label: 'build' })]);
    const restarted = watch(second, terminal.id);
    restarted.write('echo "now-$((3 + 4))-$$"');
    const shell = Number((await restarted.waitFor(/now-7-(\d+)/))[1]);
    expect(shell).not.toBe(lost);

    const pushed = second.waitForPush<[string]>('pty:restarted', ([id]) => id === terminal.id, 20_000);
    process.kill(parentOf(shell), 'SIGKILL');
    await pushed;
    expect(await reconnected(second, terminal.id, 'now-7-')).toContain(DIVIDER);
    restarted.write('echo "third-$((4 + 4))-$$"');
    expect(Number((await restarted.waitFor(/third-8-(\d+)/))[1])).not.toBe(shell);
    expect((await second.run<Listed[]>(['session', 'list'])).map((s) => s.sessionId)).toEqual([terminal.id]);

    const exited = second.waitForPush<[number]>(`pty:exit:${terminal.id}`);
    restarted.write('exit 3');
    expect((await exited)[0]).toBe(3);
    expect(await active(second)).toEqual([]);
  }, 60_000);
});

describe('a terminal holder', () => {
  // ptyManager.keep keeps a full tail as one chunk and drops all of it once the next output passes the cap.
  test.fails(
    'hands the next ouid the last megabyte its terminal printed while no ouid ran, in order',
    async () => {
      const world = createWorld();
      const first = await startOuid(world);
      const project = await addProject(first);
      const terminal = await spawnTerminal(first, { cwd: project });
      const go = path.join(world.root, 'go');
      const printed = path.join(world.root, 'printed');
      terminal.write('echo "ready-$((1 + 1))"');
      await terminal.waitFor(/ready-2/);
      terminal.write(`until [ -e ${go} ]; do sleep 0.1; done; seq 1 300000; echo "END-$((9 * 9))"; touch ${printed}`);
      await sleep(300);
      await first.stop();
      fs.writeFileSync(go, '');
      await until('the terminal never finished printing', () => fs.existsSync(printed), 30_000);

      const second = await startOuid(world);
      const tail = await reconnected(second, terminal.id, 'END-81', 30_000);
      expect(tail.length).toBeGreaterThan(512 * 1024);
      expect(tail.length).toBeLessThanOrEqual(1024 * 1024);
      // The front of the ring is cut at an arbitrary byte, so the first line may be the end of a number.
      const numbers = tail
        .split(/\r?\n/)
        .slice(1)
        .filter((line) => /^\d+$/.test(line))
        .map(Number);
      expect(numbers.at(-1)).toBe(300000);
      expect(numbers.slice(1).every((n, i) => n === numbers[i] + 1)).toBe(true);
      expect(numbers.length).toBeGreaterThan(50_000);
    },
    60_000,
  );

  test.skipIf(process.platform !== 'darwin')(
    "answers to macOS for its terminal's program itself, not for ouid, and leaves the program's environment alone",
    async () => {
      const ouid = await startOuid();
      const project = await addProject(ouid);
      const terminal = await spawnTerminal(ouid, { cwd: project });
      terminal.write('echo "pid=$(( $$ + 0 )) disclaimed=[$OUIJIT_HOLDER_DISCLAIMED]"');
      const [, shell, disclaimed] = await terminal.waitFor(/pid=(\d+) disclaimed=\[(.*?)\]/);
      expect(disclaimed).toBe('');
      const holder = parentOf(Number(shell));
      expect(holder).not.toBe(ouid.child.pid);
      expect(responsibleFor(ouid.world.root, [holder, Number(shell)])).toEqual([holder, holder]);
    },
  );
});

describe("a sandboxed terminal's resume command", () => {
  test('runs inside the sandbox the terminal ran in when it starts again, and nothing runs where that sandbox cannot launch', async () => {
    const ouid = await startOuid();
    const repo = await addProject(ouid, 'sandboxed');
    const unsandboxable = await addProject(ouid, 'unsandboxable');
    const root = ouid.world.root;
    const launcher = path.join(root, 'launcher.sh');
    const reporter = path.join(root, 'report.sh');
    const ranAt = path.join(root, 'resumed');
    fs.writeFileSync(launcher, '#!/bin/sh\n[ "$1" = -- ] && shift\nexport INSIDE_LAUNCHER=1\nexec "$@"\n', {
      mode: 0o755,
    });
    // OSC 7577: a program reports the argv that resumes it, signed with its terminal's token.
    fs.writeFileSync(
      reporter,
      `#!/bin/sh
b64() { printf %s "$1" | base64 | tr -d '\\n'; }
argv="$(b64 /bin/sh),$(b64 -c),$(b64 'echo "inside=$INSIDE_LAUNCHER" > ${ranAt}')"
body="pid=$1:time=$(date +%s):argv=$argv"
mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" | shasum -a 256 | cut -d' ' -f1)
printf '\\033]7577;%s:mac=%s\\007' "$body" "$mac"
echo "reported-$((5 * 5))"
`,
      { mode: 0o755 },
    );
    expect(await ouid.call('sandbox:set-custom-config', repo, { command: launcher })).toMatchObject({ success: true });

    const refused = await ouid.call<{ success: boolean }>('pty:spawn', {
      cwd: unsandboxable,
      projectPath: unsandboxable,
      sandbox: 'custom',
      command: `echo "inside=$INSIDE_LAUNCHER" > ${ranAt}`,
      cols: 80,
      rows: 24,
    });
    expect(refused.success).toBe(false);

    const terminal = await spawnTerminal(ouid, { cwd: repo, sandbox: 'custom' });
    terminal.write(`sh ${reporter} $$`);
    await terminal.waitFor(/reported-25/);
    expect(fs.existsSync(ranAt)).toBe(false);
    // The report is applied a moment after it is printed, with nothing outside to see that by.
    await sleep(1000);

    terminal.write('echo "shell-pid-$$"');
    const shell = Number((await terminal.waitFor(/shell-pid-(\d+)/))[1]);
    const restarted = ouid.waitForPush<[string]>('pty:restarted', ([id]) => id === terminal.id, 20_000);
    process.kill(parentOf(shell), 'SIGKILL');
    await restarted;
    await until('the resume command runs', () => fs.existsSync(ranAt));
    expect(fs.readFileSync(ranAt, 'utf8').trim()).toBe('inside=1');
    const tail = await reconnected(ouid, terminal.id, DIVIDER);
    expect(tail).toContain('reported-25');
  }, 60_000);
});

describe('ending sessions', () => {
  test('Stop All counts what runs here, then ends every terminal with what it started, even outside its group, and every chat', async () => {
    const ouid = await startOuid();
    const agent = await fakeAcpAgent(ouid);
    const project = await addProject(ouid, 'web');
    const escapee = unique('escapee');
    const shell = await spawnTerminal(ouid, { cwd: project, label: 'npm run dev' });
    const agentTerminal = await spawnTerminal(ouid, { cwd: project, taskId: 1, label: 'Fix auth' });
    const chat = unique('chat-stop-all');
    await ouid.call('chat:start', { id: chat, agent: 'acp', projectPath: project, cwd: project, taskId: null });

    const hook = (status: string, round: string) =>
      agentTerminal.write(
        `curl -s -o /dev/null -w "${round}-%{http_code}\\n" -X POST "$OUIJIT_API_URL/hook" -H "Authorization: Bearer $OUIJIT_API_TOKEN" -H 'Content-Type: application/json' -d "{\\"action\\":\\"status\\",\\"ptyId\\":\\"$OUIJIT_SESSION_ID\\",\\"status\\":\\"${status}\\"}"`,
      );
    hook('thinking', 'thinking');
    await agentTerminal.waitFor(/thinking-200/);

    // Backgrounded by an interactive shell, it runs in a process group of its own, and ignores the hangup and the polite request both.
    shell.write(
      `python3 -c "import signal,time; [signal.signal(s, signal.SIG_IGN) for s in (signal.SIGHUP, signal.SIGTERM)]; time.sleep(300)" ${escapee} &`,
    );
    await until('the escaped program runs', () => running(escapee).length === 1);

    expect(await ouid.call<MachineSessions>('sessions:local')).toMatchObject({ agents: 2, working: 1, terminals: 1 });
    expect(
      (await ouid.call<MachineSessions>('sessions:local')).sessions.map((session) => session.label).sort(),
    ).toEqual(['web', 'web / Fix auth', 'web / npm run dev']);
    expect((await ouid.run<Listed[]>(['session', 'list'])).map(({ sessionId, kind }) => ({ sessionId, kind }))).toEqual(
      expect.arrayContaining([
        { sessionId: shell.id, kind: 'terminal' },
        { sessionId: agentTerminal.id, kind: 'terminal' },
        { sessionId: chat, kind: 'chat' },
      ]),
    );

    hook('ready', 'ready');
    await agentTerminal.waitFor(/ready-200/);
    expect((await ouid.call<MachineSessions>('sessions:local')).waiting).toEqual([
      { label: 'web / Fix auth', projectPath: project, sessionId: agentTerminal.id },
    ]);

    const agentPids = agent.started().map((started) => started.pid);
    expect(agentPids).toHaveLength(1);
    expect(await ouid.call('sessions:stop-all')).toEqual({ left: 0 });
    expect(running(escapee)).toEqual([]);
    expect(agentPids.filter(alive)).toEqual([]);
    expect(await active(ouid)).toEqual([]);
    expect(await ouid.run<Listed[]>(['session', 'list'])).toEqual([]);
    expect(await ouid.call<MachineSessions>('sessions:local')).toMatchObject({
      agents: 0,
      terminals: 0,
      working: 0,
      sessions: [],
    });
  }, 60_000);

  test('removing a project ends its terminals and chats, and leaves other projects running', async () => {
    const ouid = await startOuid();
    await fakeAcpAgent(ouid);
    const [removed, kept] = [await addProject(ouid, 'removed'), await addProject(ouid, 'kept')];
    const terminals = [await spawnTerminal(ouid, { cwd: removed }), await spawnTerminal(ouid, { cwd: kept })];
    for (const [id, dir] of [
      ['chat-removed', removed],
      ['chat-kept', kept],
    ])
      await ouid.call('chat:start', { id, agent: 'acp', projectPath: dir, cwd: dir, taskId: null });

    await ouid.call('remove-project', removed);

    expect((await active(ouid)).map((session) => session.ptyId)).toEqual([terminals[1].id]);
    const listed = await ouid.run<Listed[]>(['session', 'list']);
    expect(
      listed
        .map(({ sessionId, projectPath }) => ({ sessionId, projectPath }))
        .sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
    ).toEqual(
      [
        { sessionId: 'chat-kept', projectPath: kept },
        { sessionId: terminals[1].id, projectPath: kept },
      ].sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
    );
  }, 60_000);
});
