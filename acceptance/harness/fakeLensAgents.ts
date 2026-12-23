import * as fs from 'node:fs';
import * as path from 'node:path';
import type { World } from './ouid';
import { tmpDir } from './ouid';

const LOGIN_SHELL = process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash';

export interface LensCall {
  agent: 'claude' | 'codex' | 'pi';
  args: string[];
  cwd: string;
  stdin: string;
  env: Record<string, string>;
  /** The schema the CLI was told to hold its reply to, read from wherever it was given. */
  schema: unknown;
}

/**
 * `claude`, `codex` and `pi` as a lens run uses them: headless, the prompt on
 * stdin, and the reply held to a JSON schema the way each CLI takes one.
 * `claude` puts the object under `structured_output` in its `--output-format
 * json` envelope; `codex exec` writes its last message to the `-o` file; `pi`
 * loads the `--extension` it is given and calls the tool that registers.
 */
export interface FakeLensAgents {
  env: Record<string, string>;
  /** What the next runs answer: a grouping, or null to answer without one. */
  answer(reply: unknown): void;
  /** Runs from now on wait, having read their prompt, until `release`. */
  hold(): void;
  release(): void;
  calls(): LensCall[];
}

const SCRIPT = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const dir = __DIR__;
const agent = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const fail = (message) => {
  process.stderr.write(message + '\n');
  process.exit(2);
};
const reply = JSON.parse(fs.readFileSync(path.join(dir, 'reply.json'), 'utf8'));

let stdin = '';
process.stdin.on('data', (chunk) => (stdin += chunk));
process.stdin.on('end', async () => {
  let schema;
  if (agent === 'claude') {
    if (!args.includes('-p') || flag('--output-format') !== 'json') fail('not a headless json run');
    schema = JSON.parse(flag('--json-schema'));
  } else if (agent === 'codex') {
    if (args[0] !== 'exec' || args[1] !== '-') fail('not exec reading stdin');
    schema = JSON.parse(fs.readFileSync(flag('--output-schema'), 'utf8'));
  } else {
    if (!args.includes('-p') || flag('--mode') !== 'json') fail('not a headless json run');
    schema = JSON.parse(fs.readFileSync(process.env.OUIJIT_LENS_SCHEMA, 'utf8'));
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('OUIJIT_LENS')));
  fs.appendFileSync(
    path.join(dir, 'calls'),
    JSON.stringify({ agent, args, cwd: process.cwd(), stdin, env, schema }) + '\n',
  );
  while (fs.existsSync(path.join(dir, 'hold'))) await new Promise((resolve) => setTimeout(resolve, 20));

  if (agent === 'claude') {
    const envelope = { type: 'result', subtype: 'success', is_error: false, result: '', total_cost_usd: 0.01, permission_denials: [] };
    if (reply !== null) envelope.structured_output = reply;
    process.stdout.write(JSON.stringify(envelope) + '\n');
  } else if (agent === 'codex') {
    process.stdout.write('OpenAI Codex\n--------\n');
    if (reply !== null) fs.writeFileSync(flag('-o'), JSON.stringify(reply));
  } else {
    const copy = path.join(dir, 'extension-' + process.pid + '.mjs');
    fs.copyFileSync(flag('--extension'), copy);
    const tools = [];
    (await import(copy)).default({ registerTool: (tool) => tools.push(tool) });
    const submit = tools.find((tool) => tool.name === flag('--tools'));
    if (!submit) fail('no tool called ' + flag('--tools'));
    if (reply !== null) await submit.execute('call-1', reply);
    process.stdout.write(JSON.stringify({ type: 'agent_end' }) + '\n');
  }
});
`;

/** Puts all three first on the PATH the world's login shell builds, as a user's profile would. */
export function installFakeLensAgents(world: World): FakeLensAgents {
  const dir = tmpDir('ouid-fake-lens-');
  const bin = path.join(world.home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const agent of ['claude', 'codex', 'pi']) {
    fs.writeFileSync(
      path.join(bin, agent),
      `#!${process.execPath}\n${SCRIPT.replace('__DIR__', JSON.stringify(dir))}`,
      {
        mode: 0o755,
      },
    );
  }
  const rc = 'export PATH="$HOME/.local/bin:$PATH"\n';
  for (const file of ['.zprofile', '.zshrc', '.bash_profile', '.bashrc'])
    fs.writeFileSync(path.join(world.home, file), rc);
  const answer = (reply: unknown) => fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify(reply));
  answer(null);
  return {
    env: { SHELL: LOGIN_SHELL, ZDOTDIR: world.home },
    answer,
    hold: () => fs.writeFileSync(path.join(dir, 'hold'), ''),
    release: () => fs.rmSync(path.join(dir, 'hold'), { force: true }),
    calls: () => {
      const file = path.join(dir, 'calls');
      if (!fs.existsSync(file)) return [];
      return fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as LensCall);
    },
  };
}
