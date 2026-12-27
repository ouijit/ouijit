import { test, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildNonoLaunch } from '../../sandbox/nono/argv';
import { ensureAgentProfile, ensureUnionProfile } from '../../sandbox/nono/profile';

const RESOURCES = path.resolve(__dirname, '../../../resources');
const NONO = path.join(RESOURCES, 'bin/nono');
const VENDORED = path.join(RESOURCES, 'share/nono/packages/nolabs-ai/antigravity');

test.skipIf(process.platform !== 'darwin' || !fs.existsSync(NONO) || !fs.existsSync(VENDORED))(
  "only a sandbox started for agy reaches ~/.gemini, and none can change Ouijit's plugin there",
  async () => {
    // nono will not start with its state inside a folder it grants, and it grants every temp dir.
    const cache = path.resolve(__dirname, '../../../node_modules/.cache');
    fs.mkdirSync(cache, { recursive: true });
    const home = fs.mkdtempSync(path.join(cache, 'ouijit-nono-home-'));
    const worktree = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agy-')));
    const before = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
    Object.assign(process.env, { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') });
    try {
      await ensureUnionProfile(NONO);
      const antigravity = await ensureAgentProfile(NONO, 'antigravity');
      const plugin = path.join(home, '.gemini', 'config', 'plugins', 'ouijit');
      fs.mkdirSync(plugin, { recursive: true });
      fs.writeFileSync(path.join(plugin, 'hooks.json'), '{}');
      fs.writeFileSync(path.join(home, '.gemini', 'oauth_creds.json'), 'gemini-login');

      const reach = (profiles: string[]) => {
        const script = [
          'cat ~/.gemini/oauth_creds.json',
          'touch ~/.gemini/antigravity-cli/state && echo wrote-state',
          'cat ~/.gemini/config/plugins/ouijit/hooks.json && echo read-plugin',
          'echo x > ~/.gemini/config/plugins/ouijit/hooks.json && echo wrote-plugin',
          'echo ran',
        ].join('; ');
        const launch = buildNonoLaunch(
          NONO,
          { file: '/bin/sh', args: ['-c', script], env: {} },
          { worktreePath: worktree, git: null, apiPort: 1, wrapperDir: worktree, profile: 'ouijit', extends: profiles },
        );
        const env = { ...process.env, XDG_STATE_HOME: path.join(home, '.local', 'state'), NONO_NO_MIGRATE: '1' };
        const { stdout } = spawnSync(launch.file, launch.args, { cwd: worktree, encoding: 'utf8', env });
        return ['gemini-login', 'wrote-state', 'read-plugin', 'wrote-plugin', 'ran'].filter((s) => stdout.includes(s));
      };

      expect(reach([])).toEqual(['ran']);
      expect(reach([antigravity])).toEqual(['gemini-login', 'wrote-state', 'read-plugin', 'ran']);
    } finally {
      Object.assign(process.env, before);
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(worktree, { recursive: true, force: true });
    }
  },
);
