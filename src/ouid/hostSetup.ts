/**
 * What an ouid does to the machine it runs on when another machine's ouid
 * asks: keep running after the last login ends, and start at boot.
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { APP_SLUG, OUID_ID, PRODUCT_NAME, REMOTE_FOLDER } from '../appIdentity';
import { ouidPlist } from './launch';

const run = promisify(execFile);

async function succeeds(file: string, args: string[]): Promise<string | null> {
  try {
    return (await run(file, args, { timeout: 10_000 })).stdout.trim();
  } catch {
    return null;
  }
}

let triedLinger = false;

/**
 * systemd ends a user's processes with their last login unless the user
 * lingers. Asked for once without a password; where that is refused, the
 * command an admin runs instead.
 */
export async function linger(): Promise<{ keeps: boolean; command?: string }> {
  const user = os.userInfo().username;
  const lingers = async () => {
    const answer = await succeeds('loginctl', ['show-user', user, '--property=Linger', '--value']);
    return answer === null ? fs.existsSync(`/var/lib/systemd/linger/${user}`) : answer === 'yes';
  };
  if ((await succeeds('sh', ['-c', 'command -v loginctl'])) === null) return { keeps: true };
  if (await lingers()) return { keeps: true };
  if (!triedLinger) {
    triedLinger = true;
    await succeeds('loginctl', ['--no-ask-password', 'enable-linger', '--', user]);
    if (await lingers()) return { keeps: true };
  }
  return { keeps: false, command: `sudo loginctl enable-linger ${user}` };
}

export const OUID_UNIT = `${APP_SLUG}-ouid.service`;
export const AGENT_LABEL = `${OUID_ID}.remote`;

function launcher(): string {
  return path.join(os.homedir(), REMOTE_FOLDER, 'ouid', 'ouid');
}

function unitFile(): string {
  return path.join(os.homedir(), '.config', 'systemd', 'user', OUID_UNIT);
}

function agentFile(): string {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`);
}

/**
 * With systemd, a user unit, which starts at boot only for a user who lingers;
 * on a Mac, a LaunchAgent, which starts at login.
 */
export async function startAtBoot(on: boolean): Promise<void> {
  if (process.platform === 'darwin') {
    if (!on) return fs.rmSync(agentFile(), { force: true });
    fs.mkdirSync(path.dirname(agentFile()), { recursive: true });
    const log = path.join(os.homedir(), REMOTE_FOLDER, 'data', 'ouid', 'ouid.out.log');
    fs.writeFileSync(
      agentFile(),
      ouidPlist({
        Label: AGENT_LABEL,
        ProgramArguments: [launcher()],
        RunAtLoad: true,
        StandardOutPath: log,
        StandardErrorPath: log,
      }),
    );
    return;
  }
  if (!on) {
    await succeeds('systemctl', ['--user', 'disable', OUID_UNIT]);
    fs.rmSync(unitFile(), { force: true });
    await succeeds('systemctl', ['--user', 'daemon-reload']);
    return;
  }
  fs.mkdirSync(path.dirname(unitFile()), { recursive: true });
  // KillMode=process: its terminals' holders stay when it stops.
  fs.writeFileSync(
    unitFile(),
    `[Unit]
Description=${PRODUCT_NAME}

[Service]
ExecStart=%h/${REMOTE_FOLDER}/ouid/ouid
Restart=on-failure
KillMode=process

[Install]
WantedBy=default.target
`,
  );
  await succeeds('systemctl', ['--user', 'daemon-reload']);
  if ((await succeeds('systemctl', ['--user', 'enable', OUID_UNIT])) === null)
    throw new Error('systemd would not enable the unit');
}

/** Whether ouid is set to start with the machine, so starting it goes through that. */
export function startsAtBoot(): boolean {
  return fs.existsSync(process.platform === 'darwin' ? agentFile() : unitFile());
}
