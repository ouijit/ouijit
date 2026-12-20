/**
 * CLI automation commands: standing instructions that triggers wake a run of an agent for.
 */

import * as path from 'node:path';
import type { Command } from 'commander';
import { del, get, patch, post } from '../api';
import { printError, printJson, readBody } from '../output';
import { requireProject } from '../detect';
import { SANDBOX_FLAG, parseSandboxFlag, sandboxFlagHelp } from '../sandboxFlag';
import { EVENT_KINDS, PR_CHANGES, type EventFilter, type PrChange, type Trigger } from '../../automations/definition';
import { parseAt, parseEvery } from '../../automations/schedule';
import { CHAT_AGENT_IDS } from '../../agents/model';
import type { TaskStatus } from '../../db/repos/taskRepo';

const COLUMNS: TaskStatus[] = ['todo', 'in_progress', 'in_review', 'done'];

/** Flags that take a value, in the order the triggers are built from. */
const VALUED = new Set([
  '--every',
  '--at',
  '--cron',
  '--on',
  '--in',
  '--to',
  '--change',
  '--hook',
  '--listen',
  '--keep-running',
]);
const BARE = new Set(['--mine', '--endpoint', '--url']);

interface ParsedTriggers {
  triggers: Trigger[];
  /** Whether any trigger flag was given, which on edit replaces the triggers. */
  given: boolean;
}

/**
 * The triggers in `argv`, read in order, since an event's filters belong to
 * the `--on` before them: `--on task-moved --in ouijit --to in_review --on asked`.
 */
export function parseTriggerArgs(argv: string[], projectOf: (name: string) => string): ParsedTriggers {
  const triggers: Trigger[] = [];
  let event: Extract<Trigger, { kind: 'event' }> | null = null;
  let endpoint: Extract<Trigger, { kind: 'endpoint' }> | null = null;
  let given = false;
  const needEvent = (flag: string) => {
    if (!event) throw new Error(`${flag} filters the --on before it; give --on first`);
    return event;
  };
  const needEndpoint = () => {
    if (!endpoint) {
      endpoint = { kind: 'endpoint' };
      triggers.push(endpoint);
    }
    return endpoint;
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].includes('=') ? argv[i].split(/=(.*)/s, 2) : [argv[i], undefined];
    if (flag === '--') break;
    if (!VALUED.has(flag) && !BARE.has(flag)) continue;
    given = true;
    const value = VALUED.has(flag) ? (inline ?? argv[++i]) : undefined;
    if (VALUED.has(flag) && value === undefined) throw new Error(`${flag} takes a value`);
    switch (flag) {
      case '--every':
        triggers.push({ kind: 'schedule', every: parseEvery(value!) });
        break;
      case '--at':
        triggers.push({ kind: 'schedule', ...parseAt(value!) });
        break;
      case '--cron':
        triggers.push({ kind: 'schedule', cron: value! });
        break;
      case '--on': {
        if (!(EVENT_KINDS as readonly string[]).includes(value!)) {
          throw new Error(`Invalid --on: ${value}. Must be one of: ${EVENT_KINDS.join(', ')}`);
        }
        event = { kind: 'event', on: value as EventFilter['on'] };
        triggers.push(event);
        break;
      }
      case '--in':
        needEvent(flag).project = value === 'any' ? undefined : projectOf(value!);
        break;
      case '--to': {
        const column = value!.toLowerCase().replace(/[\s-]+/g, '_') as TaskStatus;
        if (!COLUMNS.includes(column)) throw new Error(`Invalid --to: ${value}. Must be one of: ${COLUMNS.join(', ')}`);
        needEvent(flag).to = column;
        break;
      }
      case '--change':
        if (!(PR_CHANGES as readonly string[]).includes(value!)) {
          throw new Error(`Invalid --change: ${value}. Must be one of: ${PR_CHANGES.join(', ')}`);
        }
        needEvent(flag).change = value as PrChange;
        break;
      case '--mine':
        needEvent(flag).mine = true;
        break;
      case '--hook':
        needEvent(flag).hook = value;
        break;
      case '--endpoint':
        needEndpoint();
        break;
      case '--url':
        needEndpoint().url ??= 'machine';
        break;
      case '--listen':
        if (value !== 'machine' && value !== 'tailnet')
          throw new Error(`Invalid --listen: ${value}. Must be machine or tailnet`);
        needEndpoint().url = value;
        break;
      case '--keep-running':
        needEndpoint().keepRunning = value;
        break;
    }
  }
  return { triggers, given };
}

interface Project {
  name: string;
  path: string;
}

async function projectResolver(): Promise<(name: string) => string> {
  const projects = await get<Project[]>('/api/projects');
  return (name: string) => {
    if (name.startsWith('ssh://') || name.includes('/')) return name.startsWith('ssh://') ? name : path.resolve(name);
    const found = projects.filter((p) => p.name === name || path.basename(p.path) === name);
    if (found.length === 1) return found[0].path;
    throw new Error(
      found.length ? `More than one project is called ${name}; give its path` : `No project called ${name}`,
    );
  };
}

/** `?machine=ssh://<host>/` for a machine by name or host, which sends the call there. */
async function machineQuery(name: string | undefined): Promise<string> {
  if (!name) return '';
  const machines = await get<{ host: string; name?: string }[]>('/api/machines');
  const machine = machines.find((m) => m.name === name || m.host === name);
  if (!machine) return printError(`No machine called ${name}; see ouijit machine list`);
  return `machine=${encodeURIComponent(`ssh://${machine.host}/`)}`;
}

function query(...parts: string[]): string {
  const kept = parts.filter(Boolean);
  return kept.length ? `?${kept.join('&')}` : '';
}

function route(id: string, rest = ''): string {
  return `/api/automations/${encodeURIComponent(id)}${rest}`;
}

/** The words the program was given, which keep the order the triggers' flags came in; commander does not type them. */
function rawArgs(command: Command): string[] {
  let root = command;
  while (root.parent) root = root.parent;
  return (root as Command & { rawArgs: string[] }).rawArgs;
}

interface DefinitionFlags {
  instructions?: string;
  startIn?: string;
  sandbox?: string;
  agent?: string;
  cap?: string;
  timeLimit?: string;
  machine?: string;
}

async function definitionBody(opts: DefinitionFlags, command: Command): Promise<Record<string, unknown>> {
  const sandbox = opts.sandbox === 'default' ? { sandbox: 'default' } : parseSandboxFlag(opts.sandbox);
  if ('error' in sandbox) return printError(sandbox.error);
  if (opts.agent && !(CHAT_AGENT_IDS as readonly string[]).includes(opts.agent)) {
    return printError(`Invalid --agent: ${opts.agent}. Must be one of: ${CHAT_AGENT_IDS.join(', ')}`);
  }
  let parsed: ParsedTriggers;
  try {
    parsed = parseTriggerArgs(rawArgs(command), await projectResolver());
  } catch (error) {
    return printError((error as Error).message);
  }
  return {
    ...(opts.instructions !== undefined && { instructions: await readBody(opts.instructions) }),
    ...(parsed.given && { triggers: parsed.triggers }),
    ...(opts.startIn !== undefined && { startIn: opts.startIn ? path.resolve(opts.startIn) : null }),
    ...(sandbox.sandbox && { sandbox: sandbox.sandbox }),
    ...(opts.agent && { agent: opts.agent }),
    ...(opts.cap !== undefined && { cap: Number(opts.cap) }),
    ...(opts.timeLimit !== undefined && { timeLimit: Number(opts.timeLimit) }),
  };
}

const collect = (value: string, previous: string[] = []) => [...previous, value];

function definitionOptions(command: Command): Command {
  return command
    .option('--instructions <text>', 'what each run does, as written to an agent; - reads stdin')
    .option('--every <interval>', 'a schedule: 5m, 2h, 1d; repeatable', collect)
    .option('--at <time>', 'a schedule: 8:00, weekdays 9:00, mon,thu 17:30; repeatable', collect)
    .option('--cron <expr>', 'a schedule as a cron expression, in this machine’s time; repeatable', collect)
    .option(
      '--on <event>',
      `an Ouijit event (${EVENT_KINDS.join('|')}); repeatable, each with its filters after it`,
      collect,
    )
    .option('--in <project>', 'filters the --on before it: a project, by name or path, or any', collect)
    .option('--to <column>', `filters a task-moved: the column (${COLUMNS.join('|')})`, collect)
    .option('--change <change>', `filters a pr-changed: what changed (${PR_CHANGES.join('|')})`, collect)
    .option('--mine', 'filters a pr-changed: only your own pull requests')
    .option('--hook <type>', 'filters a hook-failed: start, continue, review or done', collect)
    .option('--endpoint', 'called by `ouijit automation trigger`')
    .option('--url', 'the endpoint also takes requests at a URL on this machine, with a secret')
    .option('--listen <where>', 'where the URL is reachable from: machine (default) or tailnet')
    .option('--keep-running <cmd>', 'the endpoint: a command Ouijit keeps running, which calls it')
    .option('--start-in <folder>', 'standing alone: the folder a run starts in; default its own folder')
    .option(SANDBOX_FLAG, sandboxFlagHelp('where runs go; default the project’s, or Chat’s for one standing alone'))
    .option('--agent <agent>', `the agent each run starts (${CHAT_AGENT_IDS.join('|')})`)
    .option('--cap <n>', 'deliveries it accepts an hour; default 30')
    .option('--time-limit <minutes>', 'minutes a run may take before it is stopped as failed; default 15');
}

export function registerAutomationCommands(parent: Command) {
  const automation = parent
    .command('automation')
    .description('Automations: instructions that schedules, Ouijit events or a call wake a fresh run of an agent for')
    .addHelpText(
      'after',
      `
Without --project an automation stands on its own, as a main chat does.

Examples:
  ouijit automation create "Watch CI on main" --project . --every 5m --instructions - < ci.md
  ouijit automation create "Review handoff" --project . --on task-moved --in ouijit --to in_review --instructions -
  ouijit automation create "File inbox" --endpoint --keep-running 'fswatch ~/Inbox | while read f; do ouijit automation trigger file-inbox --payload "$f" --id "$f"; done' --instructions -
  ouijit automation trigger file-inbox --payload '{"path":"~/Inbox/a.pdf"}' --id a.pdf
  ouijit automation logs watch-ci-on-main --deliveries`,
    );

  const projectFlag = async (): Promise<string | undefined> => {
    const given = parent.opts<{ project?: string }>().project;
    return given ? requireProject(given) : undefined;
  };

  definitionOptions(
    automation
      .command('create')
      .description('Create an automation; with --trial, a draft and a trial run for the user to create from')
      .argument('<name>', 'its name; its id is made from it')
      .option('--machine <name>', 'the machine it runs on; default this one, or its project’s')
      .option('--paused', 'create it without starting it')
      .option('--trial', 'a draft plus its trial run: nothing is active until the user creates it'),
  ).action(async (name: string, opts: DefinitionFlags & { paused?: boolean; trial?: boolean }, command: Command) => {
    if (!opts.instructions) return printError('Give --instructions, or - to read them from stdin');
    const body = await definitionBody(opts, command);
    const project = await projectFlag();
    printJson(
      await post(`/api/automations${query(project ? '' : await machineQuery(opts.machine))}`, {
        name,
        ...body,
        project: project ?? null,
        ...(opts.paused && { paused: true }),
        ...(opts.trial && { trial: true }),
      }),
    );
  });

  automation
    .command('list')
    .description('List automations, with their state and next and last runs')
    .option('--standalone', 'only those standing on their own')
    .option('--machine <name>', 'only those on one machine')
    .action(async (opts: { standalone?: boolean; machine?: string }) => {
      const project = await projectFlag();
      printJson(
        await get(
          `/api/automations${query(
            project ? `project=${encodeURIComponent(project)}` : '',
            opts.standalone ? 'standalone=1' : '',
            await machineQuery(opts.machine),
          )}`,
        ),
      );
    });

  const byId = (name: string, description: string, run: (id: string, machine: string) => Promise<unknown>) =>
    automation
      .command(name)
      .description(description)
      .argument('<id>', 'its id, as list shows it')
      .option('--machine <name>', 'the machine it runs on, if not this one')
      .action(async (id: string, opts: { machine?: string }) =>
        printJson(await run(id, query(await machineQuery(opts.machine)))),
      );

  byId('get', 'Its definition, state, triggers and notes', (id, q) => get(route(id, q)));
  byId('run', 'Run it now; a paused one runs once and stays paused', (id, q) => post(route(id, `/run${q}`), {}));
  byId('pause', 'Pause it: no trigger wakes it until resumed', (id, q) => post(route(id, `/pause${q}`), {}));
  byId('resume', 'Resume it, clearing Failed and Degraded', (id, q) => post(route(id, `/resume${q}`), {}));
  byId('delete', 'Delete it, its folder going to the Trash', (id, q) => del(route(id, q)));

  definitionOptions(
    automation
      .command('edit')
      .description('Change it; any trigger flag replaces all its triggers')
      .argument('<id>', 'its id, as list shows it')
      .option('--name <name>', 'a new name; its id stays')
      .option('--standalone', 'move it out of its project')
      .option('--machine <name>', 'the machine it runs on, if not this one'),
  ).action(async (id: string, opts: DefinitionFlags & { name?: string; standalone?: boolean }, command: Command) => {
    const body = await definitionBody(opts, command);
    const project = await projectFlag();
    printJson(
      await patch(route(id, query(await machineQuery(opts.machine))), {
        ...body,
        ...(opts.name && { name: opts.name }),
        ...(project ? { project } : opts.standalone ? { project: null } : {}),
      }),
    );
  });

  automation
    .command('logs')
    .description('Its runs; one run’s transcript; the delivery log; or its kept command’s output')
    .argument('<id>', 'its id, as list shows it')
    .option('--run <run-id>', 'one run, with its transcript')
    .option('--deliveries', 'every event that reached it, and what became of each')
    .option('--kept', 'what its kept command printed')
    .option('--limit <n>', 'how many, newest first; default 50')
    .option('--machine <name>', 'the machine it runs on, if not this one')
    .action(
      async (
        id: string,
        opts: { run?: string; deliveries?: boolean; kept?: boolean; limit?: string; machine?: string },
      ) => {
        const q = query(
          opts.run ? `run=${encodeURIComponent(opts.run)}` : '',
          opts.deliveries ? 'deliveries=1' : '',
          opts.kept ? 'kept=1' : '',
          opts.limit ? `limit=${encodeURIComponent(opts.limit)}` : '',
          await machineQuery(opts.machine),
        );
        printJson(await get(route(id, `/logs${q}`)));
      },
    );

  automation
    .command('trigger')
    .description(
      'Call its endpoint: → {status: accepted|duplicate|capped|refused|paused}, non-zero unless accepted or a duplicate',
    )
    .argument('<name>', 'its id')
    .option('--payload <json>', 'data the run gets, as untrusted data, up to 256 KB; - reads stdin')
    .option('--id <key>', 'the idempotency key: a repeat within 24 hours is a duplicate')
    .option('--machine <name>', 'the machine it runs on, if not this one')
    .action(async (name: string, opts: { payload?: string; id?: string; machine?: string }) => {
      const result = await post<{ status: string }>(route(name, `/trigger${query(await machineQuery(opts.machine))}`), {
        ...(opts.payload !== undefined && { payload: await readBody(opts.payload) }),
        ...(opts.id && { id: opts.id }),
      });
      printJson(result);
      if (result.status !== 'accepted' && result.status !== 'duplicate') process.exitCode = 1;
    });

  automation
    .command('secret')
    .description('Its URL’s secret: --rotate makes a new one, shown this once')
    .argument('<id>', 'its id, as list shows it')
    .option('--rotate', 'make a new secret, ending the old one')
    .option('--machine <name>', 'the machine it runs on, if not this one')
    .action(async (id: string, opts: { rotate?: boolean; machine?: string }) => {
      if (!opts.rotate)
        return printError('Only its hash is kept, so a secret is never shown again; --rotate makes a new one');
      printJson(await post(route(id, `/secret${query(await machineQuery(opts.machine))}`), {}));
    });

  automation
    .command('report')
    .description('Inside a run: the one outcome it ends with')
    .option('--nothing', 'nothing to report')
    .option('--summary <line>', 'what it did, in one line')
    .option('--needs-you', 'with --summary: the user has to act or answer')
    .option('--report <file>', 'with --summary: a longer report it wrote')
    .action(async (opts: { nothing?: boolean; summary?: string; needsYou?: boolean; report?: string }) => {
      if (!opts.nothing === !opts.summary) return printError('Give --nothing or --summary');
      if (opts.nothing && (opts.needsYou || opts.report))
        return printError('--needs-you and --report go with --summary');
      printJson(
        await post('/api/automations/report', {
          ...(opts.nothing && { nothing: true }),
          ...(opts.summary && { summary: opts.summary }),
          ...(opts.needsYou && { needsYou: true }),
          ...(opts.report && { report: path.resolve(opts.report) }),
        }),
      );
    });
}
