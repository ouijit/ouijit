/**
 * A background agent resumed with SendMessage, replayed from a real Claude
 * session. Re-record with `RECORD_CASSETTES=1` and Claude signed in.
 */
import { test, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chatHost } from '../../../chat/host';
import { CLI_REFERENCE } from '../../../hookServer';
import { getCliReferencePath } from '../../../cliReferencePath';
import { getDriver } from '../../../chat/drivers';
import { _resetCacheForTesting } from '../../../db';
import type { ChatBackgroundTask } from '../../../chat/model';
import { cassettePath, loadCassette, loadCassettes, recording, recordingSpawn, replayingSpawn } from './cassette';
import { writeFakeExecutable } from '../../fakeExecutable';

const CASSETTE = 'claude-agent-resumed';
const originalPath = process.env.PATH;
const available = recording || fs.existsSync(cassettePath(CASSETTE));

beforeAll(async () => {
  _resetCacheForTesting();
  if (!available) return;
  fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
  fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
  if (!recording) {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
    writeFakeExecutable(path.join(bin, 'claude'), `#!/bin/sh\necho "${loadCassette(CASSETTE).version}"\n`);
    process.env.PATH = `${bin}:${originalPath}`;
    process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-'));
  }
  const probe = recording ? await getDriver('claude').probe() : null;
  chatHost._setOptionsForTesting({
    spawnProcess: recording
      ? recordingSpawn(CASSETTE, 'claude', probe?.version)
      : replayingSpawn(loadCassettes(CASSETTE), { paced: { maxGapMs: 20 } }),
  });
});

afterAll(async () => {
  await chatHost.stopAll();
  process.env.PATH = originalPath;
  delete process.env.CLAUDE_CONFIG_DIR;
});

test.skipIf(!available)(
  'a background agent resumed with a message is listed under that message and timed from the resume',
  async () => {
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-resume-')));
    execFileSync('git', ['init', '-q'], { cwd });
    const id = 'pty-agent-resumed';
    const listed: ChatBackgroundTask[] = [];
    const unsubscribe = chatHost.subscribe((sessionId, { event }) => {
      if (sessionId === id && event.type === 'session') listed.push(...(event.patch.background ?? []));
    });
    await chatHost.start({ id, agent: 'claude', projectPath: cwd, cwd, taskId: null });

    await chatHost.prompt(id, {
      text:
        "Use the Agent tool with run_in_background true, description 'First job', prompt 'Do not use any tools. Reply with only: one'. " +
        "Wait for it to finish. Then use SendMessage to that agent's id with summary 'Second job' and message " +
        "'Do not use any tools. Reply with only: two'. Wait for it to finish. Then reply with only: done",
    });
    const started = Date.now();
    while (!(chatHost.snapshot(id)?.info.status === 'idle' && listed.some((t) => t.description === 'Second job'))) {
      if (Date.now() - started > (recording ? 240_000 : 20_000)) throw new Error('timed out');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const first = listed.find((task) => task.description === 'First job')!;
    const second = listed.find((task) => task.description === 'Second job')!;
    expect(second.id).toBe(first.id);
    expect(second.startedAt).toBeGreaterThan(first.startedAt);

    unsubscribe();
    await chatHost.stop(id);
  },
  300_000,
);
