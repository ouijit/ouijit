import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const AGENT_BINARIES = ['claude', 'codex', 'pi', 'opencode'];

export function realAgentMessage(binary: string): string {
  return `test reached the real ${binary} CLI; use a fake`;
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-test-home-'));

// Recording a cassette is the one run that means to reach the real agents, signed
// in as the user is, so their own config is linked into the test home.
const AGENT_CONFIG = [
  'Library/Keychains',
  '.codex/auth.json',
  '.pi/agent/auth.json',
  '.local/share/opencode/auth.json',
];
if (process.env.RECORD_CASSETTES === '1') {
  for (const entry of AGENT_CONFIG) {
    const real = path.join(os.homedir(), entry);
    if (!fs.existsSync(real)) continue;
    fs.mkdirSync(path.dirname(path.join(home, entry)), { recursive: true });
    fs.symlinkSync(real, path.join(home, entry));
  }
} else {
  const binDir = path.join(home, '.agent-guard-bin');
  fs.mkdirSync(binDir);
  for (const binary of AGENT_BINARIES) {
    fs.writeFileSync(path.join(binDir, binary), `#!/bin/sh\necho '${realAgentMessage(binary)}' >&2\nexit 1\n`, {
      mode: 0o755,
    });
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
fs.writeFileSync(
  path.join(trashBin, 'trash'),
  `#!/bin/sh\nfor p in "$@"; do d=$(mktemp -d '${TEST_TRASH}/XXXXXX') && mv "$p" "$d/" || exit 1; done\n`,
  { mode: 0o755 },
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
process.env.XDG_CONFIG_HOME = path.join(home, '.config');
process.env.XDG_DATA_HOME = path.join(home, '.local', 'share');
process.env.XDG_STATE_HOME = path.join(home, '.local', 'state');
process.env.XDG_CACHE_HOME = path.join(home, '.cache');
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
