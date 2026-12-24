import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { shutDown, startOuid, type OuidProcess } from './ouidProcess';
import { buildNonoLaunch } from '../../../sandbox/nono/argv';
import { SANDBOX_COMMAND, SANDBOX_PORT_VARIABLE } from '../../../sandbox/contract';

const repo = path.resolve(__dirname, '../../../..');
const NONO = path.join(repo, 'resources', 'bin', 'nono');
// Outside every temp dir: nono's macOS system group reads all of /private, which would grant the command by accident.
const cache = path.join(repo, 'node_modules', '.cache');
fs.mkdirSync(cache, { recursive: true });
const home = fs.realpathSync(fs.mkdtempSync(path.join(cache, 'ouijit-contract-')));
const command = SANDBOX_COMMAND.replace(/^~/, home);
const ouijitDir = path.dirname(path.dirname(command));
const project = path.join(home, 'project');
fs.mkdirSync(project);
execFileSync('git', ['init', '-q'], { cwd: project });

let ouid: OuidProcess;
let api: { url: string; token: string; port: string };

beforeAll(async () => {
  const xdg = { XDG_CONFIG_HOME: path.join(home, '.config'), XDG_STATE_HOME: path.join(home, '.local', 'state') };
  ouid = await startOuid(path.join(home, 'data'), { HOME: home, ...xdg });
  const { url, token } = (await ouid.connection.invoke('e2e:api', [])) as { url: string; token: string };
  api = { url, token, port: new URL(url).port };
  expect(await ouid.connection.invoke('add-project', [project])).toMatchObject({ success: true });
  const deadline = Date.now() + 20_000;
  while (!fs.existsSync(command)) {
    if (Date.now() > deadline) throw new Error(`ouid never installed ${command}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}, 120_000);

afterAll(async () => {
  if (ouid) await shutDown(ouid);
  fs.rmSync(home, { recursive: true, force: true });
});

const script = 'ouijit --help >/dev/null && ouijit project list';

function run(file: string, args: string[]) {
  const ran = spawnSync(file, args, {
    cwd: project,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      PATH: `${path.dirname(command)}:/usr/bin:/bin`,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_STATE_HOME: path.join(home, '.local', 'state'),
      OUIJIT_API_URL: api.url,
      OUIJIT_API_TOKEN: api.token,
      [SANDBOX_PORT_VARIABLE]: api.port,
    },
  });
  return { ok: ran.status === 0, out: `${ran.stdout}${ran.stderr}` };
}

describe('the sandbox contract', () => {
  test.skipIf(!fs.existsSync(NONO))(
    "is all the ouijit command needs inside Ouijit's own sandbox",
    () => {
      const under = (wrapperDir: string) => {
        const launch = buildNonoLaunch(
          NONO,
          { file: '/bin/sh', args: ['-c', script], env: {} },
          { worktreePath: project, git: null, apiPort: Number(api.port), wrapperDir, profile: 'default' },
        );
        return run(launch.file, launch.args);
      };

      const granted = under(ouijitDir);
      expect(granted.out).toContain(project);
      expect(granted.ok).toBe(true);

      const elsewhere = path.join(home, 'elsewhere');
      fs.mkdirSync(elsewhere, { recursive: true });
      expect(under(elsewhere).ok).toBe(false);
    },
    120_000,
  );

  test.skipIf(process.platform !== 'darwin')(
    'is all the ouijit command needs under a profile that allows nothing else of the home folder',
    () => {
      const profile = (allowCommand: boolean) => `(version 1)
(allow default)
(deny file-read* file-write* (subpath "${home}"))
${allowCommand ? `(allow file-read* process-exec (literal "${command}"))` : ''}
(allow file-read* (literal "${project}"))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:${api.port}"))
`;
      const granted = run('/usr/bin/sandbox-exec', ['-p', profile(true), '/bin/sh', '-c', script]);
      expect(granted.out).toContain(project);
      expect(granted.ok).toBe(true);

      expect(run('/usr/bin/sandbox-exec', ['-p', profile(false), '/bin/sh', '-c', script]).ok).toBe(false);
    },
    120_000,
  );
});
