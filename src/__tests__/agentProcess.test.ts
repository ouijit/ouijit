import { test, expect } from 'vitest';
import { deferredProcess, exited, lastWords, spawnAgentProcess } from '../agents';

test('an agent that dies while it is being written to is an exit, not an error the app crashes on', async () => {
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  process.on('uncaughtException', onUncaught);
  try {
    // Gone before it reads a thing, as an agent that fails to start is, while its first messages go out.
    const agent = spawnAgentProcess('/bin/sh', ['-c', 'exit 3'], process.cwd(), { PATH: process.env.PATH ?? '' });
    const writing = setInterval(() => agent.stdin.write(`${'x'.repeat(70_000)}\n`), 1);
    expect(await exited(agent)).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 100));
    clearInterval(writing);
    expect(uncaught).toEqual([]);
  } finally {
    process.off('uncaughtException', onUncaught);
  }
});

test('what an agent wrote last is kept when it arrives after its exit, without waiting on whatever holds its output open', async () => {
  const run = (script: string) => {
    const real = spawnAgentProcess('/bin/sh', ['-c', script], process.cwd(), { PATH: process.env.PATH ?? '' });
    return { real, agent: deferredProcess(Promise.resolve(real)) };
  };

  const late = run('(sleep 0.1; echo "rule is not valid" >&2) & exit 1');
  const said = lastWords(late.agent, 10_000);
  expect(await exited(late.agent)).toBe(1);
  expect(await said()).toBe('rule is not valid');

  const held = run('echo "port in use" >&2; sleep 60 & exit 1');
  const ended = Promise.all([held.agent.stdout, held.agent.stderr!].map((s) => new Promise((r) => s.once('end', r))));
  const heldSaid = lastWords(held.agent);
  held.agent.stdout.resume();
  try {
    expect(await exited(held.agent)).toBe(1);
    expect(await heldSaid()).toBe('port in use');
    await ended;
  } finally {
    held.real.kill('SIGKILL');
  }
});
