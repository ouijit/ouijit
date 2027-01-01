import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import { tokenFile } from '../../tokenFile';

import { registerTagCommands } from '../../../cli/commands/tag';
import { startHookServer, stopHookServer } from '../../../hookServer';
import { getApiPort } from '../../../apiPort';
import { issueToken, revokeAllTokens } from '../../../apiAuth';
import { initCliPanels } from '../../../cliPanels';
import { invoke, onPush, type PushListener } from '../../../ipc/helpers';
import type { CliTagOp, CliTagResponse } from '../../../types';

// Live PTYs need a spawned shell; these two stand in for open terminals.
vi.mock('../../../ptyManager', () => ({
  isPtyActive: (ptyId: string) => ptyId === 'pty-a' || ptyId === 'pty-b',
  getPtyTaskContext: () => null,
  callerTerminal: (ptyId: string) => ptyId,
}));

/**
 * The renderer end of the bridge: answers each `cli:tag-op` push on
 * `cli-tags:respond`, as the window's listener does, with a tag at most once per terminal whatever its case.
 */
function fakeRenderer(): PushListener {
  const tags = new Map<string, string[]>([
    ['pty-a', []],
    ['pty-b', []],
  ]);
  const answer = (op: CliTagOp): CliTagResponse => {
    if (op.action === 'list') {
      const names = [...new Set([...tags.values()].flat())];
      return {
        ok: true,
        listing: names.map((name) => ({
          name,
          sessions: [...tags]
            .filter(([, t]) => t.includes(name))
            .map(([ptyId]) => ({ sessionId: ptyId, label: ptyId, projectPath: '/p' })),
        })),
      };
    }
    const current = tags.get(op.ptyId!) ?? [];
    const has = (t: string) => t.toLowerCase() === op.tag?.toLowerCase();
    if (op.action === 'add' && !current.some(has)) tags.set(op.ptyId!, [...current, op.tag!]);
    if (op.action === 'remove')
      tags.set(
        op.ptyId!,
        current.filter((t) => !has(t)),
      );
    if (op.action === 'clear') tags.set(op.ptyId!, []);
    return { ok: true, tags: tags.get(op.ptyId!) };
  };
  return (channel, [op]) => {
    if (channel !== 'cli:tag-op') return;
    const tagOp = op as CliTagOp;
    setImmediate(() => void invoke('cli-tags:respond', [tagOp.requestId, answer(tagOp)]));
  };
}

let stopRenderer = () => {};

async function ouijit(...args: string[]): Promise<unknown> {
  const chunks: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((data) => {
    chunks.push(String(data));
    return true;
  });
  const program = new Command();
  program.exitOverride();
  registerTagCommands(program);
  try {
    await program.parseAsync(['tag', ...args], { from: 'user' });
  } finally {
    spy.mockRestore();
  }
  return JSON.parse(chunks.join(''));
}

beforeEach(async () => {
  revokeAllTokens();
  stopRenderer = onPush(fakeRenderer());
  initCliPanels();
  await startHookServer();
  vi.stubEnv('OUIJIT_API_URL', `http://127.0.0.1:${getApiPort()}`);
  vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken('pty-a', 'host')));
  vi.stubEnv('OUIJIT_SESSION_ID', 'pty-a');
});

afterEach(async () => {
  stopRenderer();
  vi.unstubAllEnvs();
  await stopHookServer();
});

describe('ouijit tag', () => {
  test('adds, reads, removes and clears tags on the terminal it runs in, or on one it names', async () => {
    expect(await ouijit('get')).toEqual({ sessionId: 'pty-a', tags: [] });
    expect(await ouijit('add', 'review')).toEqual({ sessionId: 'pty-a', tags: ['review'] });
    expect(await ouijit('add', 'needs/design')).toEqual({ sessionId: 'pty-a', tags: ['review', 'needs/design'] });
    expect(await ouijit('add', 'review', 'pty-b')).toEqual({ sessionId: 'pty-b', tags: ['review'] });
    expect(await ouijit('get')).toEqual({ sessionId: 'pty-a', tags: ['review', 'needs/design'] });

    expect(await ouijit('list')).toEqual([
      {
        name: 'review',
        sessions: [expect.objectContaining({ sessionId: 'pty-a' }), expect.objectContaining({ sessionId: 'pty-b' })],
      },
      { name: 'needs/design', sessions: [expect.objectContaining({ sessionId: 'pty-a' })] },
    ]);

    expect(await ouijit('remove', 'needs/design')).toEqual({ sessionId: 'pty-a', tags: ['review'] });
    expect(await ouijit('clear', 'pty-b')).toEqual({ sessionId: 'pty-b', tags: [] });
    expect(await ouijit('clear')).toEqual({ sessionId: 'pty-a', tags: [] });
    await expect(ouijit('get', 'pty-gone')).rejects.toThrow(/not found/);
  });
});
