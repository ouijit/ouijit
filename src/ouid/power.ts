import { spawn, type ChildProcess } from 'node:child_process';
import koffi from 'koffi';
import { chatHost } from '../chat/host';
import { getGlobalSetting } from '../db';
import { pushRaw } from '../ipc/helpers';
import { getLogger } from '../logger';
import { connectedMachines } from './machines';
import { localSessions } from './sessions';
import type { KeepAwakeStatus, MachineSessions } from '../types';
import { PRODUCT_NAME } from '../appIdentity';

const powerLog = getLogger().scope('ouid:power');

export const KEEP_AWAKE_KEY = 'power:keepAwake';
const CHECK_MS = 10_000;

/**
 * "Keep awake while agents work": while the setting is on and an agent here
 * has a turn running, hold off idle sleep, which a closed lid on battery
 * overrides. On macOS it is a power assertion named for what holds it, so
 * Activity Monitor and `pmset -g assertions` say why; elsewhere, or if that
 * fails, `caffeinate -i` or `systemd-inhibit`.
 */
interface Hold {
  release(): void;
  rename?(name: string): boolean;
}

let hold: Hold | null = null;
let holdName = '';

type Assertions = {
  create(name: string): number | null;
  release(id: number): void;
};

let assertions: Assertions | null | undefined;

function macAssertions(): Assertions | null {
  if (assertions !== undefined) return assertions;
  assertions = null;
  if (process.platform !== 'darwin') return null;
  try {
    const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    const iokit = koffi.load('/System/Library/Frameworks/IOKit.framework/IOKit');
    const cfString = cf.func('void *CFStringCreateWithCString(void *alloc, const char *text, uint32_t encoding)');
    const cfRelease = cf.func('void CFRelease(void *ref)');
    const create = iokit.func(
      'int IOPMAssertionCreateWithName(void *type, uint32_t level, void *name, _Out_ uint32_t *id)',
    );
    const release = iokit.func('int IOPMAssertionRelease(uint32_t id)');
    const UTF8 = 0x08000100;
    const ON = 255;
    assertions = {
      create(name) {
        const type = cfString(null, 'PreventUserIdleSystemSleep', UTF8);
        const label = cfString(null, name, UTF8);
        const id = [0];
        const result = create(type, ON, label, id) as number;
        cfRelease(type);
        cfRelease(label);
        return result === 0 ? id[0] : null;
      },
      release(id) {
        release(id);
      },
    };
  } catch (error) {
    powerLog.warn('power assertions unavailable', { error: String(error) });
  }
  return assertions;
}

function assertionHold(name: string): Hold | null {
  const api = macAssertions();
  let id = api?.create(name) ?? null;
  if (!api || id === null) return null;
  return {
    release: () => api.release(id!),
    rename(next) {
      const replacement = api.create(next);
      if (replacement === null) return false;
      api.release(id!);
      id = replacement;
      return true;
    },
  };
}

function processHold(): Hold | null {
  const command: [string, string[]] | null =
    process.platform === 'darwin'
      ? ['/usr/bin/caffeinate', ['-i', '-w', String(process.pid)]]
      : process.platform === 'linux'
        ? [
            'systemd-inhibit',
            ['--what=idle', '--why=Agents are working', 'tail', `--pid=${process.pid}`, '-f', '/dev/null'],
          ]
        : null;
  if (!command) return null;
  const child: ChildProcess = spawn(command[0], command[1], { stdio: 'ignore' });
  child.on('error', (error) => {
    powerLog.warn('could not hold off sleep', { error: String(error) });
    if (hold?.release === stop) hold = null;
  });
  const stop = () => child.kill();
  return { release: stop };
}

export function holdReason(working: number): string {
  return `${PRODUCT_NAME}: ${working} ${working === 1 ? 'agent' : 'agents'} working`;
}

function holdFor(working: number): void {
  const name = holdReason(working);
  if (hold && name !== holdName && hold.rename?.(name)) holdName = name;
  if (hold) return;
  hold = assertionHold(name) ?? processHold();
  holdName = name;
  if (hold) powerLog.info('holding off idle sleep', { reason: name });
}

function release(): void {
  if (!hold) return;
  hold.release();
  hold = null;
  powerLog.info('letting the machine sleep');
}

let status: KeepAwakeStatus = { on: false, here: 0, elsewhere: [] };
let elsewhere: string[] = [];

export function keepAwakeStatus(): KeepAwakeStatus {
  return status;
}

async function workingElsewhere(): Promise<string[]> {
  const counted = await Promise.all(
    connectedMachines().map((machine) =>
      (machine.invoke('sessions:local', []) as Promise<MachineSessions>)
        .then((sessions) => (sessions.working > 0 ? machine.name : null))
        .catch(() => null),
    ),
  );
  return counted.filter((name): name is string => !!name);
}

export async function updateKeepAwake(remote = false): Promise<void> {
  const on = (await getGlobalSetting(KEEP_AWAKE_KEY)) === '1';
  const here = localSessions().working;
  if (remote) elsewhere = await workingElsewhere();
  if (on && here > 0) holdFor(here);
  else release();
  const next = { on, here, elsewhere };
  if (JSON.stringify(next) === JSON.stringify(status)) return;
  status = next;
  pushRaw('power:changed', [status]);
}

export function installKeepAwake(): void {
  chatHost.subscribe((_id, { event }) => {
    if (event.type === 'session' && event.patch.status) void updateKeepAwake();
  });
  setInterval(() => void updateKeepAwake(true), CHECK_MS).unref();
  process.on('exit', release);
}
