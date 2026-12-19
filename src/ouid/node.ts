/**
 * ouid under plain Node, as `ouid.cjs`: how it runs everywhere, on this
 * computer with `--local`. Its native modules, holder and CLI sit beside the
 * bundle.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseOuidArgs, runBridge, runOuid } from './main';
import { spawnDetached } from './launch';
import { OUID_UNIT, startsAtBoot } from './hostSetup';
import { payloadBeside } from './machines';
import { relayedFetch, relayReady } from './linearRelay';
import { relayLinearThrough } from '../linear/client';
import { hasLegacyCredentials, keptByAppStore, keychainStore, storeCredentialsIn } from '../linear/credentials';
import { macKeychain } from '../linear/keychain';
import { linuxSecretService } from '../linear/secretService';
import { watchSandboxMarker } from '../sandbox/nono/binary';
import { cloneAsAnotherMachine } from '../repoCloner';

const here = __dirname;
const local = process.argv.includes('--local');
if (!local) {
  relayLinearThrough({ fetch: relayedFetch, ready: relayReady });
  cloneAsAnotherMachine();
}
const args = parseOuidArgs(process.argv);
const options = {
  ...args,
  userData: args.userData || path.join(os.homedir(), '.ouijit', 'data'),
  cliPath:
    args.cliPath ??
    [path.join(here, 'cli', 'ouijit.js'), path.join(here, 'dist-cli', 'ouijit.js')].find((file) => fs.existsSync(file)),
  resourcesRoot:
    args.resourcesRoot ??
    [here, path.join(here, '..', 'resources')].find((dir) => fs.existsSync(path.join(dir, 'bin', 'ouijit-holder'))),
};

const keychain = macKeychain('Ouijit') ?? (local ? linuxSecretService('Ouijit') : null);
if (keychain) storeCredentialsIn(keychainStore(keychain, options.userData));
else if (local) {
  storeCredentialsIn(keptByAppStore);
  relayLinearThrough({ fetch: relayedFetch, ready: () => relayReady() && hasLegacyCredentials() });
}

function version(): string {
  try {
    return fs.readFileSync(path.join(here, 'version'), 'utf8').trim();
  } catch {
    return 'dev';
  }
}

const fail = (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
};

/**
 * Started from an SSH login, so that it outlives it: on Linux as a unit of the
 * user's systemd manager, outside the login's own scope, which ends with it.
 */
function startDetached(): void {
  fs.mkdirSync(options.userData, { recursive: true, mode: 0o700 });
  const command = [process.execPath, __filename, `--user-data=${options.userData}`];
  if (process.platform === 'linux' && startsAtBoot()) {
    try {
      execFileSync('systemctl', ['--user', 'start', OUID_UNIT], { stdio: 'ignore', timeout: 10_000 });
      return;
    } catch {
      // fall through to a unit of its own
    }
  }
  if (process.platform === 'linux') {
    try {
      // KillMode=process: its holders stay when it stops, as they do under launchd.
      execFileSync(
        'systemd-run',
        [
          '--user',
          '--quiet',
          '--collect',
          '--setenv=HOME',
          '-p',
          'KillMode=process',
          `--unit=ouijit-ouid-${process.pid}`,
          ...command,
        ],
        { stdio: 'ignore', timeout: 10_000 },
      );
      return;
    } catch {
      // no user manager to run it
    }
  }
  spawnDetached({ program: command[0], args: command.slice(1), logPath: path.join(options.userData, 'ouid.out.log') });
}

watchSandboxMarker(path.join(here, 'no-sandbox'));

if (args.bridge) {
  void runBridge(options, startDetached).catch(fail);
} else {
  void runOuid({ ...options, version: version(), payload: payloadBeside(here, version()) }).catch(fail);
}
