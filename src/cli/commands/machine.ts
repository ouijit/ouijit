/**
 * CLI machine commands: what Settings → Machines does, for other computers reached over SSH.
 */

import type { Command } from 'commander';
import { get, post, patch, del } from '../api';
import { printJson, printError } from '../output';
import type { MachineInfo } from '../../types';

const SETTLE_MS = 90_000;

function onOff(flag: string, value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (value !== 'on' && value !== 'off') return printError(`Invalid ${flag}: ${value}. Must be on or off`);
  return value === 'on';
}

function route(name: string, rest = ''): string {
  return `/api/machines/${encodeURIComponent(name)}${rest}`;
}

/** Adding dials and probes before there is anything to agree to, or a reason it cannot go on. */
async function settled(host: string): Promise<MachineInfo | undefined> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const machine = (await get<MachineInfo[]>('/api/machines')).find((m) => m.host === host);
    if (!machine?.adding || machine.adding.consent || machine.adding.error || Date.now() > deadline) return machine;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

export function registerMachineCommands(parent: Command) {
  const machine = parent
    .command('machine')
    .description('Other computers Ouijit runs on over SSH, as Settings → Machines; changes from a host terminal')
    .addHelpText(
      'after',
      `
Examples:
  ouijit machine list
  ouijit machine add gpu-server --name GPU
  ouijit machine install GPU
  ouijit machine set GPU --start-at-boot on --forward-agent off`,
    );

  machine
    .command('list')
    .description('List machines: state, agents found there and signed in, and the command that keeps it running')
    .action(async () => printJson(await get('/api/machines')));

  machine
    .command('hosts')
    .description('List the Hosts in ~/.ssh/config, which add takes by name')
    .action(async () => printJson(await get('/api/machines/ssh-hosts')));

  machine
    .command('add')
    .description('Connect to a machine and say what installing Ouijit there would copy; install agrees to it')
    .argument('<host>', 'a Host from ~/.ssh/config, or user@host[:port]')
    .option('--name <name>', 'what it is called here; its host if left out')
    .option('--no-wait', 'return at once rather than when it waits for consent or fails')
    .action(async (target: string, opts: { name?: string; wait: boolean }) => {
      const added = await post<MachineInfo>('/api/machines', { target, name: opts.name });
      printJson(opts.wait ? ((await settled(added.host)) ?? added) : added);
    });

  machine
    .command('install')
    .description('Agree to install Ouijit on a machine being added, or update an older one')
    .argument('<name>', 'its name or host')
    .action(async (name: string) => printJson(await post(route(name, '/install'))));

  machine
    .command('cancel')
    .description('Stop adding a machine, keeping nothing, or keep it on its release rather than updating')
    .argument('<name>', 'its name or host')
    .action(async (name: string) => printJson(await post(route(name, '/cancel'))));

  machine
    .command('remove')
    .description('Connect, end its sessions and delete what Ouijit installed there, then forget the machine')
    .argument('<name>', 'its name or host')
    .option('--forget', "if it can't be reached, forget it here anyway, leaving what was installed there")
    .action(async (name: string, opts: { forget?: boolean }) =>
      printJson(await del(route(name) + (opts.forget ? '?forget=1' : ''))),
    );

  machine
    .command('reconnect')
    .description('Dial a machine now')
    .argument('<name>', 'its name or host')
    .action(async (name: string) => printJson(await post(route(name, '/reconnect'))));

  machine
    .command('trust')
    .description('Trust the Ouijit now answering on a machine that was rebuilt or replaced')
    .argument('<name>', 'its name or host')
    .action(async (name: string) => printJson(await post(route(name, '/trust'))));

  machine
    .command('retry-sandbox')
    .description('Try again to verify and install a sandbox on a machine that has none')
    .argument('<name>', 'its name or host')
    .action(async (name: string) => printJson(await post(route(name, '/retry-sandbox'))));

  machine
    .command('login')
    .description('Show the command that signs in to a machine whose SSH needs a login, to run in a terminal')
    .argument('<name>', 'its name or host')
    .action(async (name: string) => printJson(await get(route(name, '/login-command'))));

  machine
    .command('set')
    .description('Change what is given; what is left out stays as it was')
    .argument('<name>', 'its name or host')
    .option('--enabled <state>', 'whether Ouijit reaches it at all (on|off)')
    .option('--start-at-boot <state>', 'start Ouijit there when it boots, not only once dialed (on|off)')
    .option('--forward-agent <state>', "forward this computer's SSH agent to it (on|off)")
    .action(async (name: string, opts: { enabled?: string; startAtBoot?: string; forwardAgent?: string }) => {
      const body = Object.fromEntries(
        Object.entries({
          enabled: onOff('--enabled', opts.enabled),
          startAtBoot: onOff('--start-at-boot', opts.startAtBoot),
          forwardAgent: onOff('--forward-agent', opts.forwardAgent),
        }).filter(([, value]) => value !== undefined),
      );
      if (Object.keys(body).length === 0) return printError('Nothing to set: give at least one option');
      printJson(await patch(route(name), body));
    });
}
