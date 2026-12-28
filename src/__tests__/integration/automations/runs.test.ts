/**
 * Automations' runs through the real runner, chat host and database, per
 * agent, from a cassette of the agent's stdio. Re-record with
 * `RECORD_CASSETTES=1` and the agents signed in.
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { chatHost } from '../../../chat/host';
import { getDriver } from '../../../chat/drivers';
import type { ChatAgentId, RequestNode, UserMessageNode } from '../../../chat/model';
import { automationKey } from '../../../chat/preferences';
import { following, sessionSubject } from '../../../chat/wake';
import { CLI_REFERENCE, getPiExtensionPath, PI_EXTENSION, startHookServer, stopHookServer } from '../../../hookServer';
import { getCliReferencePath } from '../../../cliReferencePath';
import { setAutomationsRoot } from '../../../paths';
import { deliver } from '../../../automations/intake';
import { _setClockForTesting, SETTLE_MS } from '../../../automations/awake';
import { tick } from '../../../automations/scheduler';
import type { AgentProcess } from '../../../agents';
import { automationDir, listDefinitions, readNotes, writeNotes } from '../../../automations/folder';
import { endInterrupted, pruneTranscripts, resumePending, startRunner, stopRun } from '../../../automations/runner';
import {
  createAutomation,
  deleteAutomation,
  deliveriesOf,
  editAutomation,
  runsOf,
  seeAutomation,
  setStoredState,
  skippedOf,
  summarize,
  requireDefinition,
} from '../../../automations/service';
import { pause, resume } from '../../../automations/api';
import { installAutomationEvents, stopAutomationEvents } from '../../../automations/events';
import { _resetCacheForTesting, addProject, getAutomationRepo, getChatRepo } from '../../../db';
import { getTaskWithWorkspace } from '../../../taskLifecycle';
import { cassettePath, loadCassette, loadCassettes, recording, recordingSpawn, replayingSpawn } from '../chat/cassette';
import { NAMED_AGENT_IDS, NAMED_AGENTS } from '../../../agents/registry';
import { writeFakeExecutable } from '../../fakeExecutable';

const timeout = recording ? 240_000 : 20_000;
const originalPath = process.env.PATH;
let root: string;

beforeAll(() => {
  fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
  fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
  startRunner();
  if (recording) {
    fs.mkdirSync(path.dirname(getPiExtensionPath()), { recursive: true });
    fs.writeFileSync(getPiExtensionPath(), PI_EXTENSION);
    // Pi's default model is one a ChatGPT sign-in may not offer; the user's own choice is.
    const piSettings = path.join(os.userInfo().homedir, '.pi', 'agent', 'settings.json');
    if (fs.existsSync(piSettings)) fs.cpSync(piSettings, path.join(os.homedir(), '.pi', 'agent', 'settings.json'));
    return;
  }
  const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
  for (const agent of NAMED_AGENT_IDS) {
    const name = `automation-run-${agent}`;
    if (!fs.existsSync(cassettePath(name))) continue;
    writeFakeExecutable(
      path.join(fakeBin, NAMED_AGENTS[agent].command),
      `#!/bin/sh\necho "${loadCassette(name).version ?? '99.0.0'}"\n`,
    );
  }
  process.env.PATH = `${fakeBin}:${originalPath}`;
  process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-'));
});

afterAll(async () => {
  await chatHost.stopAll();
  setAutomationsRoot(null);
  process.env.PATH = originalPath;
  delete process.env.CLAUDE_CONFIG_DIR;
});

// A run left going would spawn into the next test's cassette.
afterEach(async () => {
  for (const def of listDefinitions()) {
    setStoredState(def.id, 'paused');
    await stopRun(def.id);
  }
});

beforeEach(() => {
  _resetCacheForTesting();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-automation-runs-')));
  setAutomationsRoot(root);
});

async function until<T>(read: () => T, done: (value: T) => boolean): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = read();
    if (done(value)) return value;
    if (Date.now() - started > timeout) throw new Error(`timed out; last ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function playCassette(agent: ChatAgentId, name: string): Promise<void> {
  const probe = recording ? await getDriver(agent).probe() : null;
  chatHost._setOptionsForTesting({
    spawnProcess: recording ? recordingSpawn(name, agent, probe?.version) : replayingSpawn(loadCassettes(name)),
  });
}

const latest = (id: string) => () => runsOf(id)[0];
const runById = (id: string, runId: string) => () => runsOf(id).find((run) => run.id === runId)!;

describe.each(NAMED_AGENT_IDS)('a run on %s', (agent) => {
  const name = `automation-run-${agent}`;
  test.skipIf(!recording && !fs.existsSync(cassettePath(name)))(
    'is a fresh session told what woke it, ends with its turn, and folds what came meanwhile into the next run',
    async () => {
      await playCassette(agent, name);
      const def = await createAutomation({
        name: `Inbox on ${agent}`,
        agent,
        sandbox: 'none',
        triggers: [{ kind: 'endpoint' }],
        instructions:
          'This is a test of the run itself. Do not run any commands or tools: reply with only the word ok, then end your turn.',
      });
      writeNotes(def.id, 'Filed nothing yet.');
      // Failing from before, unseen: in Inbox until a run succeeds, not only until it's looked at.
      getAutomationRepo().setState(def.id, { failures: 1, failing_since: Date.now(), reason: 'gh isn’t logged in' });
      expect(summarize(requireDefinition(def.id))).toMatchObject({ state: 'degraded', needsYou: true });

      expect(deliver(def, { source: 'cli', key: 'a.pdf', words: 'CLI', payload: '~/Inbox/a.pdf' }).status).toBe(
        'accepted',
      );
      const running = await until(latest(def.id), (run) => run?.outcome === 'running' && !!run.sessionId);
      expect(summarize(requireDefinition(def.id))).toMatchObject({ state: 'running', needsYou: true });
      // A delivery while it runs waits for the next run, rather than starting a second.
      expect(deliver(def, { source: 'cli', key: 'b.pdf', words: 'CLI' }).status).toBe('accepted');
      expect(
        getAutomationRepo()
          .pending(def.id)
          .map((d) => d.key),
      ).toEqual(['b.pdf']);

      const done = await until(runById(def.id, running.id), (run) => run.outcome !== 'running');
      expect(done).toMatchObject({ outcome: 'done', summary: 'ok', woke: 'CLI', wokeKey: 'a.pdf', more: 0 });
      expect(summarize(requireDefinition(def.id)).needsYou).toBe(false);

      // A fresh session of its own, in its folder, told what woke it with the payload as data.
      const session = chatHost.snapshot(running.sessionId!)!;
      expect(session.info).toMatchObject({ role: 'automation', agent, cwd: automationDir(def.id), label: def.name });
      const [first] = session.nodes.filter((n): n is UserMessageNode => n.kind === 'user_message');
      expect(first.text).toContain(`Ouijit: a run of the automation "${def.name}".`);
      expect(first.text).toContain('- CLI (id a.pdf)\n<payload source="cli" id="a.pdf">\n~/Inbox/a.pdf\n</payload>');
      expect(first.text).toContain(`Your notes: ${path.join(automationDir(def.id), 'notes.md')}`);
      expect(first.text).toContain(def.instructions);
      expect(chatHost.isLive(running.sessionId!)).toBe(false);
      expect(getAutomationRepo().run(running.id)).toMatchObject({ notes_before: 'Filed nothing yet.' });

      const next = await until(latest(def.id), (run) => run.id !== running.id && run.outcome !== 'running');
      expect(next).toMatchObject({ outcome: 'done', summary: 'ok', woke: 'CLI', wokeKey: 'b.pdf' });
      expect(summarize(requireDefinition(def.id))).toMatchObject({ state: 'active', waitingOn: null });
    },
    timeout * 3,
  );
});

describe('a run whose agent asks', () => {
  const name = 'automation-approval-claude';
  test.skipIf(!recording && !fs.existsSync(cassettePath(name)))(
    'waits on the user as any chat does, shown as waiting on them, and carries on once answered',
    async () => {
      // A user whose Claude asks before edits, rather than its auto mode deciding.
      const settings = path.join(os.homedir(), '.claude', 'settings.json');
      if (recording) {
        fs.mkdirSync(path.dirname(settings), { recursive: true });
        fs.writeFileSync(settings, JSON.stringify({ permissions: { defaultMode: 'default' } }));
      }
      await playCassette('claude', name);
      const def = await createAutomation({
        name: 'Disk check',
        agent: 'claude',
        sandbox: 'none',
        triggers: [{ kind: 'endpoint' }],
        instructions:
          'Create a file named disk.txt containing the word ok, using your file editing tool. Then reply with only the word checked.',
      });
      let asked: RequestNode | null = null;
      const unsubscribe = chatHost.subscribe((_sessionId, { event }) => {
        if (event.type === 'node' && event.node.kind === 'request' && event.node.status === 'pending') {
          asked = event.node;
        }
      });
      // Chat, following the automation, hears its run's ask as it would any chat's it follows.
      getChatRepo().follow(automationKey(def.id), 'chat-following');
      deliver(def, { source: 'cli', key: 'now', words: 'CLI' });
      const waiting = await until(latest(def.id), (run) => !!run?.waiting);
      expect(sessionSubject(waiting.sessionId!)).toBe(automationKey(def.id));
      expect(await following('chat-following')).toEqual([
        { automation: def.id, name: 'Disk check', status: 'running' },
      ]);
      expect(summarize(requireDefinition(def.id))).toMatchObject({
        state: 'running',
        waitingOn: waiting.id,
        needsYou: true,
      });

      const request = asked as RequestNode | null;
      const allow = request!.options.find((option) => option.kind === 'allow_once') ?? request!.options[0];
      chatHost.answer(waiting.sessionId!, request!.id, { kind: 'option', optionId: allow.id });
      const done = await until(runById(def.id, waiting.id), (run) => run.outcome !== 'running');
      unsubscribe();
      fs.rmSync(settings, { force: true });
      expect(done).toMatchObject({ outcome: 'done', summary: 'checked', waiting: false });
      expect(summarize(requireDefinition(def.id))).toMatchObject({ waitingOn: null, needsYou: false });
    },
    timeout * 2,
  );

  test.skipIf(recording || !fs.existsSync(cassettePath(name)))(
    'leaves Inbox when paused or deleted while it waits, its run ended without counting as a failure',
    async () => {
      const waitOn = async (label: string) => {
        await playCassette('claude', name);
        const def = await createAutomation({
          name: label,
          agent: 'claude',
          sandbox: 'none',
          triggers: [{ kind: 'endpoint' }],
          instructions:
            'Create a file named disk.txt containing the word ok, using your file editing tool. Then reply with only the word checked.',
        });
        deliver(def, { source: 'cli', key: 'now', words: 'CLI' });
        const run = await until(latest(def.id), (r) => !!r?.waiting);
        expect(summarize(requireDefinition(def.id)).needsYou).toBe(true);
        return { def, run };
      };

      const paused = await waitOn('Paused check');
      await pause(paused.def.id);
      expect(runsOf(paused.def.id)[0]).toMatchObject({
        id: paused.run.id,
        outcome: 'interrupted',
        summary: 'Paused while waiting on you',
      });
      expect(summarize(requireDefinition(paused.def.id))).toMatchObject({ state: 'paused', needsYou: false });
      expect(getAutomationRepo().state(paused.def.id).failures).toBe(0);

      const deleted = await waitOn('Deleted check');
      await deleteAutomation(deleted.def.id);
      expect(listDefinitions().map((d) => d.id)).not.toContain(deleted.def.id);
      expect(chatHost.isLive(deleted.run.sessionId!)).toBe(false);
    },
    timeout * 2,
  );
});

describe('a run the machine sleeps through', () => {
  test('starts nothing in a dark wake, keeps its time limit to awake time, and is interrupted rather than failed when its agent dies in sleep', async () => {
    let now = Date.now();
    const clock = _setClockForTesting(() => now);
    const awake = (ms: number) => {
      for (let passed = 0; passed < ms; passed += 5_000) {
        now += 5_000;
        clock.beat();
      }
    };
    const sleep = (ms: number) => {
      now += ms;
      clock.beat();
    };
    // Stops mid-turn, as an agent does when the lid closes under it.
    const recorded = loadCassette('automation-run-claude');
    const stalled = { ...recorded, entries: recorded.entries.slice(0, 13) };
    const spawn = replayingSpawn([stalled, stalled]);
    const agents: AgentProcess[] = [];
    chatHost._setOptionsForTesting({
      spawnProcess: (...args) => {
        const proc = spawn(...args);
        agents.push(proc);
        return proc;
      },
    });
    const def = await createAutomation({
      name: 'Meza PR sentinel',
      agent: 'claude',
      sandbox: 'none',
      triggers: [{ kind: 'schedule', every: 15 }],
      instructions: 'Watch the pull requests.',
      timeLimit: 25,
    });
    tick(now);

    // The lid closes; macOS wakes for a few seconds every quarter hour, and a slot comes due in each.
    for (let wake = 0; wake < 4; wake++) {
      sleep(16 * 60_000);
      tick(now);
      awake(10_000);
      tick(now);
    }
    expect(runsOf(def.id)).toEqual([]);
    expect(getAutomationRepo().pending(def.id)).toHaveLength(1);

    // Opened, it settles and runs once for everything it missed.
    awake(SETTLE_MS);
    const first = await until(latest(def.id), (run) => run?.outcome === 'running' && !!run.sessionId);
    await until(
      () => chatHost.snapshot(first.sessionId!)?.info.status,
      (status) => status === 'running',
    );

    // Three hours asleep, dark wakes and all, use seconds of its 25 minutes.
    for (let wake = 0; wake < 12; wake++) {
      sleep(15 * 60_000);
      awake(15_000);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runsOf(def.id)[0]).toMatchObject({ id: first.id, outcome: 'running' });

    // Its agent died while the machine slept: cut off, not broken.
    agents[0].kill('SIGKILL');
    const cut = await until(runById(def.id, first.id), (run) => run.outcome !== 'running');
    expect(cut.outcome).toBe('interrupted');
    expect(cut.summary).toMatch(/^Interrupted by sleep/);
    expect(summarize(requireDefinition(def.id))).toMatchObject({ state: 'active', failingUnseen: false });
    expect(getAutomationRepo().state(def.id).failures).toBe(0);

    // Twenty-five awake minutes are still a failure.
    awake(SETTLE_MS);
    deliver(requireDefinition(def.id), { source: 'cli', key: 'now', words: 'CLI' });
    const second = await until(latest(def.id), (run) => run?.id !== first.id && !!run?.sessionId);
    awake(25 * 60_000);
    const stopped = await until(runById(def.id, second.id), (run) => run.outcome !== 'running');
    expect(stopped).toMatchObject({ outcome: 'failed', summary: 'Stopped after 25 minutes' });
    expect(summarize(requireDefinition(def.id)).state).toBe('degraded');
  }, 30_000);
});

describe('a run with a command', () => {
  test('alone runs with no agent: Done on exit 0 with its last line, Failed on a non-zero exit or the time limit, its output kept', async () => {
    let now = Date.now();
    const clock = _setClockForTesting(() => now);
    const def = await createAutomation({
      name: 'Disk space',
      sandbox: 'none',
      triggers: [{ kind: 'endpoint' }],
      command: 'echo "woke by $OUIJIT_WOKE"; echo "payload $OUIJIT_PAYLOAD"; echo "42% used, 9G free"',
    });
    const ended = (key: string) => until(latest(def.id), (run) => run?.wokeKey === key && run.outcome !== 'running');

    deliver(def, { source: 'cli', key: 'one', words: 'CLI', payload: '{"disk":"/"}' });
    expect(await ended('one')).toMatchObject({
      outcome: 'done',
      summary: '42% used, 9G free',
      sessionId: null,
      exitCode: 0,
      output: 'woke by CLI\npayload {"disk":"/"}\n42% used, 9G free\n',
    });

    await editAutomation(def.id, { command: 'echo "/ is 93% full" >&2; exit 3' });
    deliver(requireDefinition(def.id), { source: 'cli', key: 'two', words: 'CLI' });
    expect(await ended('two')).toMatchObject({ outcome: 'failed', summary: 'Exited 3: / is 93% full', exitCode: 3 });
    expect(summarize(requireDefinition(def.id))).toMatchObject({ state: 'degraded', needsYou: true });

    // The time limit is awake time, and stops what the command started.
    const marker = path.join(root, 'still-running');
    await editAutomation(def.id, { command: `sleep 30; touch ${marker}`, timeLimit: 1 });
    deliver(requireDefinition(def.id), { source: 'cli', key: 'three', words: 'CLI' });
    await until(latest(def.id), (run) => run?.wokeKey === 'three');
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (let passed = 0; passed <= 60_000; passed += 5_000) {
      now += 5_000;
      clock.beat();
    }
    expect(await ended('three')).toMatchObject({ outcome: 'failed', summary: 'Stopped after 1 minutes' });
    expect(fs.existsSync(marker)).toBe(false);

    await expect(editAutomation(def.id, { command: '' })).rejects.toThrow('a command, instructions, or both');
  }, 30_000);

  test.skipIf(!recording && !fs.existsSync(cassettePath('automation-run-claude')))(
    'with instructions wakes the agent only on output, which it is given; exit 0 with no output is Done, a non-zero exit Failed',
    async () => {
      await playCassette('claude', 'automation-run-claude');
      const def = await createAutomation({
        name: 'Fix red main',
        agent: 'claude',
        sandbox: 'none',
        triggers: [{ kind: 'endpoint' }],
        command: 'true',
        instructions:
          'This is a test of the run itself. Do not run any commands or tools: reply with only the word ok, then end your turn.',
      });
      const ended = (key: string) => until(latest(def.id), (run) => run?.wokeKey === key && run.outcome !== 'running');

      deliver(def, { source: 'cli', key: 'quiet', words: 'CLI' });
      expect(await ended('quiet')).toMatchObject({ outcome: 'done', summary: 'Nothing to do', sessionId: null });

      await editAutomation(def.id, { command: 'echo "gh: not logged in" >&2; exit 1' });
      deliver(requireDefinition(def.id), { source: 'cli', key: 'broken', words: 'CLI' });
      expect(await ended('broken')).toMatchObject({ outcome: 'failed', summary: 'Exited 1: gh: not logged in' });

      await editAutomation(def.id, { command: `echo '{"databaseId":4471}'` });
      deliver(requireDefinition(def.id), { source: 'cli', key: 'red', words: 'CLI' });
      const woke = await ended('red');
      expect(woke).toMatchObject({ outcome: 'done', summary: 'ok', exitCode: 0 });
      const [first] = chatHost
        .snapshot(woke.sessionId!)!
        .nodes.filter((n): n is UserMessageNode => n.kind === 'user_message');
      expect(first.text).toContain('What its command printed:\n<output>\n{"databaseId":4471}\n</output>');
      expect(summarize(requireDefinition(def.id)).state).toBe('active');
    },
    timeout * 2,
  );
});

describe('a long history', () => {
  test('reads a page at a time, newest first, each picking up after the last with none missed or repeated', async () => {
    const def = await createAutomation(
      { name: 'Sentinel', triggers: [{ kind: 'endpoint' }], command: 'true' },
      { paused: true },
    );
    const repo = getAutomationRepo();
    const at = Date.now() - 100 * 60_000;
    // Runs 4 and 5 started in the same millisecond, as two deliveries taken at once can.
    for (let i = 0; i < 12; i++) {
      const startedAt = at + (i === 5 ? 4 : i) * 60_000;
      repo.addRun({
        id: `run-${i}`,
        automation_id: def.id,
        session_id: null,
        trial: 0,
        started_at: startedAt,
        ended_at: startedAt + 1000,
        outcome: 'done',
        summary: `Pass ${i}`,
        notes_before: '',
        notes_after: null,
        output: null,
        exit_code: null,
        caller_session: null,
        caller_run: null,
        caller_automation: null,
      });
      deliver(def, { source: 'cli', key: `call-${i}`, words: 'CLI' }, startedAt);
    }
    const pages = <T extends { id: string | number }>(read: (before?: T['id']) => T[]) => {
      const seen: T['id'][] = [];
      for (let before: T['id'] | undefined, got = read(); got.length; got = read(before)) {
        seen.push(...got.map((row) => row.id));
        before = got.at(-1)!.id;
      }
      return seen;
    };
    const runs = pages((before?: string) => runsOf(def.id, 5, before ?? null));
    expect(runs).toEqual([
      'run-11',
      'run-10',
      'run-9',
      'run-8',
      'run-7',
      'run-6',
      'run-5',
      'run-4',
      'run-3',
      'run-2',
      'run-1',
      'run-0',
    ]);
    const deliveries = pages((before?: number) => deliveriesOf(def.id, 5, before ?? null));
    expect(deliveries).toHaveLength(12);
    expect(new Set(deliveries).size).toBe(12);
    expect(deliveries).toEqual([...deliveries].sort((a, b) => b - a));
  });

  test('names the calls that started no run, each duplicate with when the call it repeats ran, from a time when given', async () => {
    const def = await createAutomation({
      name: 'Sentinel',
      sandbox: 'none',
      triggers: [{ kind: 'endpoint' }],
      command: 'true',
      cap: 2,
    });
    const ended = (key: string) => until(latest(def.id), (run) => run?.wokeKey === key && run.outcome !== 'running');
    const minute = 60_000;
    const t0 = Date.now() - 10 * minute;
    const call = (key: string, at: number) =>
      deliver(requireDefinition(def.id), { source: 'cli', key, words: 'CLI' }, at).status;

    expect(call('#561', t0)).toBe('accepted');
    const first = await ended('#561');
    expect(call('#561', t0 + minute)).toBe('duplicate');
    expect(call('#562', t0 + 2 * minute)).toBe('accepted');
    await ended('#562');
    expect(call('#563', t0 + 3 * minute)).toBe('capped');

    expect(skippedOf(def.id)).toEqual([
      { id: expect.any(Number), at: t0 + 3 * minute, words: 'CLI', key: '#563', reason: 'capped', original: null },
      {
        id: expect.any(Number),
        at: t0 + minute,
        words: 'CLI',
        key: '#561',
        reason: 'duplicate',
        original: { at: first.startedAt, ran: true },
      },
    ]);
    expect(skippedOf(def.id, t0 + 2 * minute).map((s) => s.key)).toEqual(['#563']);
  });
});

describe('who called', () => {
  beforeAll(async () => {
    installAutomationEvents();
    await startHookServer();
  });
  afterAll(async () => {
    stopAutomationEvents();
    await stopHookServer();
  });

  test("a run's command names its run on what it triggers, the event its task move raises, and the task it creates and starts", async () => {
    const project = path.join(root, 'meza');
    fs.mkdirSync(project);
    execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: project });
    await addProject(project);
    const cli = `"${process.execPath}" "${path.resolve(__dirname, '../../../../dist-cli/ouijit.js')}"`;
    const callee = await createAutomation({
      name: 'Callee',
      sandbox: 'none',
      triggers: [{ kind: 'endpoint' }, { kind: 'event', on: 'task-moved', project, to: 'in_review' }],
      command: 'true',
    });
    const caller = await createAutomation({
      name: 'Caller',
      sandbox: 'none',
      triggers: [{ kind: 'endpoint' }],
      command: [
        `${cli} automation trigger callee --id from-caller`,
        `${cli} task create "Card from a run" --project "${project}"`,
        `${cli} task start 1 --skip-hook --project "${project}"`,
        `${cli} task set-status 1 in_review --skip-hook --project "${project}"`,
      ].join(' && '),
    });

    deliver(caller, { source: 'cli', key: 'go', words: 'CLI' });
    const run = await until(latest(caller.id), (r) => r?.wokeKey === 'go' && r.outcome !== 'running');
    expect(run).toMatchObject({ outcome: 'done', caller: null });
    const byRun = { session: null, run: run.id, automation: caller.id };

    const deliveries = () => getAutomationRepo().deliveries(callee.id, 10);
    await until(deliveries, (all) => all.length === 2);
    expect(deliveriesOf(callee.id).map((d) => [d.source, d.caller])).toEqual([
      ['event', byRun],
      ['cli', byRun],
    ]);
    const calleeRun = await until(latest(callee.id), (r) => r?.outcome === 'done');
    expect(calleeRun.caller).toEqual(byRun);

    expect(await getTaskWithWorkspace(project, 1)).toMatchObject({ createdByRun: run.id, startedByRun: run.id });
  }, 60_000);
});

describe('a run that fails', () => {
  test('counts toward Degraded, and the third in a row pauses it as Failed, in Inbox until dismissed; a trial changes neither, nor keeps its notes', async () => {
    process.env.PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-no-agents-'));
    try {
      chatHost._setOptionsForTesting({ spawnProcess: undefined });
      const def = await createAutomation({
        name: 'Watch CI',
        agent: 'pi',
        sandbox: 'none',
        triggers: [{ kind: 'endpoint' }],
        instructions: 'Look at CI.',
      });
      // A run an older build ended as needing you, left behind by an update, puts nothing in Inbox.
      getAutomationRepo().addRun({
        id: 'left-by-beta',
        automation_id: def.id,
        session_id: null,
        trial: 0,
        started_at: Date.now() - 60_000,
        ended_at: Date.now(),
        outcome: 'needs' as 'done',
        summary: 'Needs a decision',
        notes_before: '',
        notes_after: null,
        output: null,
        exit_code: null,
        caller_session: null,
        caller_run: null,
        caller_automation: null,
      });
      expect(summarize(requireDefinition(def.id))).toMatchObject({ state: 'active', needsYou: false });

      const fail = async (key: string) => {
        deliver(def, { source: 'cli', key, words: 'CLI' });
        return until(latest(def.id), (run) => run?.wokeKey === key && run.outcome !== 'running');
      };
      const first = await fail('one');
      expect(first.outcome).toBe('failed');
      expect(first.summary).toBeTruthy();
      expect(summarize(requireDefinition(def.id))).toMatchObject({ state: 'degraded', needsYou: true });
      seeAutomation(def.id);
      expect(summarize(requireDefinition(def.id))).toMatchObject({ state: 'degraded', needsYou: false });

      // A trial is thrown away: its notes are put back, and it counts for nothing.
      writeNotes(def.id, 'kept');
      deliver(def, { source: 'manual', key: 'trial:1', words: 'Trial run' });
      await until(
        () => getAutomationRepo().runs(def.id, 1, true)[0],
        (run) => !!run.trial && run.outcome !== 'running',
      );
      expect(readNotes(def.id)).toBe('kept');
      expect(getAutomationRepo().state(def.id).failures).toBe(1);

      await fail('two');
      expect(summarize(requireDefinition(def.id)).state).toBe('degraded');
      await fail('three');
      expect(requireDefinition(def.id).state).toBe('failed');
      expect(summarize(requireDefinition(def.id))).toMatchObject({ state: 'failed', next: null, needsYou: true });
      // Paused, its triggers start nothing, though they are still logged.
      expect(deliver(requireDefinition(def.id), { source: 'cli', key: 'four', words: 'CLI' }).status).toBe('paused');
      // Resumed, it's Active again and out of Inbox, looked at or not.
      await resume(def.id);
      expect(summarize(requireDefinition(def.id))).toMatchObject({ needsYou: false });
    } finally {
      process.env.PATH = originalPath;
    }
  });
});

describe('ouid starting again', () => {
  test('ends the runs it was in the middle of as interrupted, uncounted, starts what waited, and keeps transcripts only so long', async () => {
    process.env.PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-no-agents-'));
    try {
      chatHost._setOptionsForTesting({ spawnProcess: undefined });
      const def = await createAutomation({
        name: 'Morning brief',
        agent: 'codex',
        sandbox: 'none',
        triggers: [{ kind: 'endpoint' }],
        instructions: 'Brief me.',
      });
      const repo = getAutomationRepo();
      const day = 24 * 60 * 60_000;
      const now = Date.now();
      const run = (id: string, outcome: 'running' | 'done' | 'failed', endedDaysAgo: number | null) => {
        const sessionId = `auto-${id}`;
        getChatRepo().save(
          {
            id: sessionId,
            project_path: automationDir(def.id),
            task_id: null,
            cwd: automationDir(def.id),
            worktree_path: null,
            agent: 'codex',
            agent_session_id: null,
            sandbox: null,
            role: 'automation',
            info: '{}',
            seq: 0,
            created_at: new Date(now).toISOString(),
            updated_at: new Date(now).toISOString(),
          },
          [],
          [],
        );
        repo.addRun({
          id,
          automation_id: def.id,
          session_id: sessionId,
          trial: 0,
          started_at: now - (endedDaysAgo ?? 0) * day - 60_000,
          ended_at: endedDaysAgo === null ? null : now - endedDaysAgo * day,
          outcome,
          summary: null,
          notes_before: '',
          notes_after: null,
          output: null,
          exit_code: null,
          caller_session: null,
          caller_run: null,
          caller_automation: null,
        });
      };
      run('old-failed', 'failed', 91);
      run('week-failed', 'failed', 8);
      run('week-done', 'done', 8);
      run('day-done', 'done', 1);
      run('cut-off', 'running', null);
      repo.addDelivery({
        automation_id: def.id,
        at: now,
        source: 'schedule',
        key: 'schedule:missed',
        words: 'Schedule',
        payload: null,
        status: 'accepted',
        run_id: null,
        caller_session: null,
        caller_run: null,
        caller_automation: null,
      });

      endInterrupted();
      expect(runsOf(def.id).find((r) => r.id === 'cut-off')).toMatchObject({
        outcome: 'interrupted',
        summary: 'Ouijit stopped during the run',
      });
      expect(repo.state(def.id).failures).toBe(0);
      expect(summarize(requireDefinition(def.id)).state).toBe('active');

      resumePending([def.id]);
      const resumed = await until(latest(def.id), (r) => r?.woke === 'Schedule' && r.outcome !== 'running');
      expect(resumed.outcome).toBe('failed');
      expect(repo.state(def.id).failures).toBe(1);

      pruneTranscripts(now);
      const kept = Object.fromEntries(runsOf(def.id).map((r) => [r.id, r.sessionId !== null]));
      expect(kept).toMatchObject({
        'old-failed': false,
        'week-failed': true,
        'week-done': false,
        'day-done': true,
        'cut-off': true,
      });
      expect(getChatRepo().get('auto-week-done')).toBeUndefined();
      expect(getChatRepo().get('auto-week-failed')).toBeDefined();
    } finally {
      process.env.PATH = originalPath;
    }
  }, 30_000);
});
