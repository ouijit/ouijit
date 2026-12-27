import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { NAMED_AGENTS, type NamedAgentId } from '../agents/registry';
import { writeFakeExecutable } from './fakeExecutable';

export const AGENT_BINARIES = Object.values(NAMED_AGENTS).map((agent) => agent.command);

export function realAgentMessage(binary: string): string {
  return `test reached the real ${binary} CLI; use a fake`;
}

// The unit and renderer projects run several files in one process, and each has
// to start from what the run started with, whatever the last one left behind.
const STARTED_WITH = Symbol.for('ouijit.tests.startedWith');
const shared = process as unknown as { [STARTED_WITH]?: { env: NodeJS.ProcessEnv } };
const startedWith = (shared[STARTED_WITH] ??= { env: { ...process.env } });
for (const name of Object.keys(process.env)) if (!(name in startedWith.env)) delete process.env[name];
Object.assign(process.env, startedWith.env);

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-test-home-')));
// Out of the repo, so nothing a test runs can come to depend on the checkout it is standing in.
process.chdir(home);

// Recording a cassette is the one run that means to reach the real agents, signed
// in as the user is, so their own config is linked into the test home.
export const AGENT_LOGINS: Record<NamedAgentId, string> = {
  claude: 'Library/Keychains',
  codex: '.codex/auth.json',
  pi: '.pi/agent/auth.json',
  opencode: '.local/share/opencode/auth.json',
  // Empty: it says to look in the Keychain, which claude's entry links in.
  antigravity: '.gemini/antigravity-unified-session',
};
if (process.env.RECORD_CASSETTES === '1') {
  for (const entry of Object.values(AGENT_LOGINS)) {
    const real = path.join(os.homedir(), entry);
    if (!fs.existsSync(real)) continue;
    fs.mkdirSync(path.dirname(path.join(home, entry)), { recursive: true });
    fs.symlinkSync(real, path.join(home, entry));
  }
} else {
  const binDir = path.join(home, '.agent-guard-bin');
  fs.mkdirSync(binDir);
  for (const binary of AGENT_BINARIES) {
    writeFakeExecutable(path.join(binDir, binary), `#!/bin/sh\necho '${realAgentMessage(binary)}' >&2\nexit 1\n`);
  }
  process.env.PATH = [binDir, process.env.PATH ?? ''].join(path.delimiter);
  // Re-reading the login shell's environment would put the real PATH back in front of these.
  process.env.OUIJIT_E2E_STUB_AGENTS = '1';
}

/** Where `trash` puts what a test sends to the Trash: each item in a folder of its own, under its own name. */
export const TEST_TRASH = path.join(home, 'test-trash');
const trashBin = path.join(home, '.trash-guard-bin');
fs.mkdirSync(trashBin);
fs.mkdirSync(TEST_TRASH);
writeFakeExecutable(
  path.join(trashBin, 'trash'),
  `#!/bin/sh\nfor p in "$@"; do d=$(mktemp -d "\${0%/*}/../test-trash/XXXXXX") && mv "$p" "$d/" || exit 1; done\n`,
);
process.env.PATH = [trashBin, process.env.PATH ?? ''].join(path.delimiter);

/** Each item named `name` that went to the Trash, where it is now. */
export function trashed(name: string): string[] {
  return fs
    .readdirSync(TEST_TRASH)
    .map((dir) => path.join(TEST_TRASH, dir, name))
    .filter((item) => fs.existsSync(item));
}

// os.homedir() reads HOME, so this also moves Ouijit's own ~/.config/Ouijit and
// ~/Ouijit/worktrees. The rest are the agents' own overrides, which win over HOME.
process.env.HOME = home;
// Or every commit starts another process, to see whether the repo wants tidying.
fs.writeFileSync(path.join(home, '.gitconfig'), '[maintenance]\n\tauto = false\n');
process.env.XDG_CONFIG_HOME = path.join(home, '.config');
process.env.XDG_DATA_HOME = path.join(home, '.local', 'share');
process.env.XDG_STATE_HOME = path.join(home, '.local', 'state');
process.env.XDG_CACHE_HOME = path.join(home, '.cache');
if (os.homedir() !== home) throw new Error(`setting HOME did not move os.homedir() from ${os.homedir()}`);
for (const override of [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'PI_CODING_AGENT_DIR',
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_DIR',
]) {
  delete process.env[override];
}

// A run inside an Ouijit terminal inherits that app's userData and API.
for (const name of Object.keys(process.env)) {
  if (name.startsWith('OUIJIT_')) delete process.env[name];
}
