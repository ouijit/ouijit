import { spawn, type ChildProcess } from 'node:child_process';
import { chatHost } from '../chat/host';
import { stillWorking } from '../chat/model';
import { getGlobalSetting } from '../db';
import { anyThinking } from '../hookStatus';
import { getLogger } from '../logger';

const powerLog = getLogger().scope('ouid:power');

export const KEEP_AWAKE_KEY = 'power:keepAwake';
const CHECK_MS = 10_000;

/**
 * "Keep awake while agents work": while the setting is on and an agent has a
 * turn running, hold off idle sleep. It is the OS's idle-sleep assertion
 * (`caffeinate -i` on macOS, `systemd-inhibit` on Linux), which a closed lid
 * on battery overrides.
 */
let holder: ChildProcess | null = null;

function hold(): void {
  if (holder) return;
  const command: [string, string[]] | null =
    process.platform === 'darwin'
      ? ['/usr/bin/caffeinate', ['-i', '-w', String(process.pid)]]
      : process.platform === 'linux'
        ? [
            'systemd-inhibit',
            ['--what=idle', '--why=Agents are working', 'tail', `--pid=${process.pid}`, '-f', '/dev/null'],
          ]
        : null;
  if (!command) return;
  holder = spawn(command[0], command[1], { stdio: 'ignore' });
  holder.on('error', (error) => {
    powerLog.warn('could not hold off sleep', { error: String(error) });
    holder = null;
  });
  holder.on('exit', () => (holder = null));
  powerLog.info('holding off idle sleep');
}

function release(): void {
  if (!holder) return;
  holder.kill();
  holder = null;
  powerLog.info('letting the machine sleep');
}

function agentsWorking(): boolean {
  return anyThinking() || chatHost.list().some(stillWorking);
}

export async function updateKeepAwake(): Promise<void> {
  const on = (await getGlobalSetting(KEEP_AWAKE_KEY)) === '1';
  if (on && agentsWorking()) hold();
  else release();
}

export function installKeepAwake(): void {
  chatHost.subscribe((_id, { event }) => {
    if (event.type === 'session' && event.patch.status) void updateKeepAwake();
  });
  setInterval(() => void updateKeepAwake(), CHECK_MS).unref();
  process.on('exit', release);
}
