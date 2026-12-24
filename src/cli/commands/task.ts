/**
 * CLI task commands — full task lifecycle via REST API.
 */

import type { Command } from 'commander';
import { get, post, patch, del, projectQuery } from '../api';
import { printJson, printError, readBody } from '../output';
import { startRefusal, taskChat } from '../chatStart';
import { SANDBOX_FLAG, parseSandboxFlag, sandboxFlagHelp } from '../sandboxFlag';
import { CHAT_AGENT_IDS, isChatAgentId } from '../../chat/model';

const HOOK_SANDBOX_HELP = sandboxFlagHelp("run the hook in this sandbox instead of the hook's own setting");

const SURFACE_FLAG = '--surface <surface>';
const SURFACE_HELP = 'open the task in this surface (terminal or chat) instead of the chat setting';

const AGENT_FLAG = '--agent <agent>';
const AGENT_HELP = `open the task as a chat with this agent, which gets its first message (${CHAT_AGENT_IDS.join('|')})`;

const MODEL_FLAG = '--model <id>';
const MODEL_HELP =
  'open the task as a chat on this model, chosen before its first message; an id the agent lacks fails, listing those it has';
const PROMPT_HELP = 'task prompt/description, or - to read it from stdin';

const VALID_STATUSES = ['todo', 'in_progress', 'in_review', 'done'];

interface HookFlags {
  runHook?: boolean;
  skipHook?: boolean;
  hookCommand?: string;
  sandbox?: string;
  surface?: string;
  agent?: string;
  model?: string;
}

type HookBody = {
  hookMode?: string;
  hookCommand?: string;
  hookSandbox?: string;
  surface?: string;
  agent?: string;
  model?: string;
};

/**
 * Resolve the --run-hook / --skip-hook / --hook-command flags into the
 * `hookMode` / `hookCommand` fields the task-start API understands, plus the
 * independent --sandbox override as `hookSandbox`.
 *
 * The hook flags are mutually exclusive. When none is passed the renderer falls
 * back to its default behavior (the start-hook dialog) — exactly what a kanban
 * todo → in_progress drop does.
 */
function resolveHookFlags(opts: HookFlags): HookBody | { error: string } {
  const parsed = parseSandboxFlag(opts.sandbox);
  if ('error' in parsed) return parsed;
  const hookSandbox = parsed.sandbox;
  const mode = resolveHookMode(opts);
  if ('error' in mode) return mode;
  if (opts.surface !== undefined && opts.surface !== 'terminal' && opts.surface !== 'chat') {
    return { error: `--surface must be terminal or chat, not ${opts.surface}` };
  }
  if (opts.agent !== undefined && !isChatAgentId(opts.agent)) {
    return { error: `--agent must be one of ${CHAT_AGENT_IDS.join(', ')}, not ${opts.agent}` };
  }
  if (opts.agent !== undefined && opts.surface === 'terminal') return { error: '--agent opens the task as a chat' };
  if (opts.model !== undefined && opts.surface === 'terminal') return { error: '--model opens the task as a chat' };
  return {
    ...mode,
    ...(hookSandbox && { hookSandbox }),
    ...(opts.surface && { surface: opts.surface }),
    ...(opts.agent && { agent: opts.agent }),
    ...(opts.model && { model: opts.model }),
  };
}

/** A task started with `--model` reports its chat's start, which fails on a model its agent does not have. */
async function reportStart(project: string, taskNumber: number, model: string | undefined, result: unknown) {
  const chat = model && (await taskChat(project, taskNumber));
  const refused = chat && (await startRefusal(chat));
  if (refused) throw new Error(`${refused}. Task ${taskNumber} is started; its chat did not start.`);
  printJson(result);
}

function resolveHookMode(opts: HookFlags): { hookMode?: string; hookCommand?: string } | { error: string } {
  const used = [
    opts.runHook ? '--run-hook' : null,
    opts.skipHook ? '--skip-hook' : null,
    opts.hookCommand !== undefined ? '--hook-command' : null,
  ].filter((f): f is string => f !== null);
  if (used.length > 1) {
    return { error: `Only one of ${used.join(', ')} may be used` };
  }
  if (opts.runHook) return { hookMode: 'run' };
  if (opts.skipHook) return { hookMode: 'skip' };
  if (opts.hookCommand !== undefined) {
    if (!opts.hookCommand.trim()) return { error: '--hook-command requires a non-empty command' };
    return { hookMode: 'command', hookCommand: opts.hookCommand };
  }
  return {};
}

/**
 * Resolve the hook flags for a `set-status` transition into the request body
 * the status API understands. Every status that fires a hook — in_progress
 * (continue), in_review (review), and done — supports the same
 * --run-hook / --skip-hook / --hook-command trio as `task start`, riding on the
 * `hookMode` / `hookCommand` body fields. With no flag the renderer shows that
 * column's hook dialog, exactly like a kanban drop. `todo` fires no hook, so
 * any hook flag is rejected.
 *
 * Rejecting flags on `todo` (rather than ignoring them) surfaces typos like
 * `Todo` instead of silently dropping the request's intent.
 */
function resolveStatusHookFlags(status: string, opts: HookFlags): { body: HookBody } | { error: string } {
  if (status === 'todo') {
    if (opts.runHook || opts.skipHook || opts.hookCommand !== undefined || opts.sandbox !== undefined) {
      return { error: 'Hook flags do not apply when setting status to "todo" — no hook runs on that transition' };
    }
    return { body: {} };
  }

  // in_progress / in_review / done — same semantics as `task start`.
  const resolved = resolveHookFlags(opts);
  if ('error' in resolved) return resolved;
  return { body: resolved };
}

const STATUS_LABELS: Record<string, string> = {
  todo: 'Todo',
  in_progress: 'In Progress',
  in_review: 'In Review',
  done: 'Done',
};

export function registerTaskCommands(parent: Command, requireProject: () => Promise<string>) {
  const task = parent
    .command('task')
    .description('Manage tasks')
    .addHelpText(
      'after',
      `
Examples:
  ouijit task create "Fix login bug"
  ouijit task create "Refactor auth" --prompt "Extract auth middleware"
  ouijit task list
  ouijit task current
  ouijit task start 5
  ouijit task start 5 --run-hook
  ouijit task start 5 --skip-hook
  ouijit task start 5 --hook-command "claude"
  ouijit task set-status 5 in_review
  ouijit task set-status 5 in_review --run-hook
  ouijit task set-status 5 in_review --skip-hook
  ouijit task set-status 5 in_review --hook-command "claude review"
  ouijit task set-status 5 done
  ouijit task set-status 5 done --run-hook
  ouijit task set-status 5 done --skip-hook
  ouijit task set-status 5 done --hook-command "npm run deploy"
  ouijit task bulk-set-status done 5 6 7
  ouijit task bulk-set-status done 5 6 7 --skip-hook
  ouijit task set-name 5 "Better name"
  ouijit task trash 5
  ouijit task restore 5`,
    );

  task
    .command('list')
    .description('List all tasks (JSON array)')
    .action(async () => {
      const project = await requireProject();
      const tasks = await get(`/api/tasks${projectQuery(project)}`);
      printJson(tasks);
    });

  task
    .command('get')
    .description('Get task by number')
    .argument('<number>', 'task number')
    .action(async (number: string) => {
      const num = parseInt(number, 10);
      if (isNaN(num)) return printError('Task number must be an integer');
      const project = await requireProject();
      const t = await get(`/api/tasks/${num}${projectQuery(project)}`);
      if (!t) return printError(`Task ${num} not found`);
      printJson(t);
    });

  task
    .command('current')
    .description('Get the task owning this terminal (uses OUIJIT_SESSION_ID)')
    .action(async () => {
      if (!process.env['OUIJIT_SESSION_ID']) {
        return printError('OUIJIT_SESSION_ID not set — run from an Ouijit terminal');
      }
      const t = await get('/api/tasks/current');
      if (!t) return printError('Current terminal is not associated with a task');
      printJson(t);
    });

  task
    .command('create')
    .description('Create a todo task')
    .argument('<name>', 'task name')
    .option('--prompt <text>', PROMPT_HELP)
    .action(async (name: string, opts: { prompt?: string }) => {
      const project = await requireProject();
      const prompt = opts.prompt === undefined ? undefined : await readBody(opts.prompt);
      const result = await post(`/api/tasks${projectQuery(project)}`, { name, prompt });
      if (!(result as { success?: boolean }).success) return printError('Failed to create task');
      printJson(result);
    });

  task
    .command('start')
    .description('Start task (creates worktree)')
    .argument('<number>', 'task number')
    .option('--branch <name>', 'custom branch name')
    .option('--run-hook', 'run the configured start hook immediately, no dialog')
    .option('--skip-hook', 'spawn the terminal but run no hook')
    .option('--hook-command <cmd>', 'spawn the terminal running a one-off custom command')
    .option(SANDBOX_FLAG, HOOK_SANDBOX_HELP)
    .option(SURFACE_FLAG, SURFACE_HELP)
    .option(AGENT_FLAG, AGENT_HELP)
    .option(MODEL_FLAG, MODEL_HELP)
    .action(async (number: string, opts: { branch?: string } & HookFlags) => {
      const num = parseInt(number, 10);
      if (isNaN(num)) return printError('Task number must be an integer');
      const hook = resolveHookFlags(opts);
      if ('error' in hook) return printError(hook.error);
      const project = await requireProject();
      const result = await post(`/api/tasks/${num}/start${projectQuery(project)}`, {
        branchName: opts.branch,
        ...hook,
      });
      if (!(result as { success?: boolean }).success) {
        return printError((result as { error?: string }).error || 'Failed to start task');
      }
      await reportStart(project, num, opts.model, result);
    });

  task
    .command('create-and-start')
    .description('Create + start in one step')
    .argument('<name>', 'task name')
    .option('--prompt <text>', PROMPT_HELP)
    .option('--branch <name>', 'custom branch name')
    .option('--run-hook', 'run the configured start hook immediately, no dialog')
    .option('--skip-hook', 'spawn the terminal but run no hook')
    .option('--hook-command <cmd>', 'spawn the terminal running a one-off custom command')
    .option(SANDBOX_FLAG, HOOK_SANDBOX_HELP)
    .option(SURFACE_FLAG, SURFACE_HELP)
    .option(AGENT_FLAG, AGENT_HELP)
    .option(MODEL_FLAG, MODEL_HELP)
    .action(async (name: string, opts: { prompt?: string; branch?: string } & HookFlags) => {
      const hook = resolveHookFlags(opts);
      if ('error' in hook) return printError(hook.error);
      const project = await requireProject();
      const prompt = opts.prompt === undefined ? undefined : await readBody(opts.prompt);
      const result = await post(`/api/tasks/start${projectQuery(project)}`, {
        name,
        prompt,
        branchName: opts.branch,
        ...hook,
      });
      if (!(result as { success?: boolean }).success) {
        return printError((result as { error?: string }).error || 'Failed to create and start task');
      }
      const started = (result as { task?: { taskNumber?: number } }).task?.taskNumber;
      if (started === undefined) return printJson(result);
      await reportStart(project, started, opts.model, result);
    });

  task
    .command('set-status')
    .description('Set task status')
    .argument('<number>', 'task number')
    .argument('<status>', 'new status (todo|in_progress|in_review|done)')
    .option('--run-hook', "run this transition's configured hook immediately, no dialog")
    .option('--skip-hook', 'skip the hook for this transition (continue/review/done)')
    .option('--hook-command <cmd>', 'run a one-off command instead of the configured hook for this transition')
    .option(SANDBOX_FLAG, HOOK_SANDBOX_HELP)
    .action(async (number: string, status: string, opts: HookFlags) => {
      const num = parseInt(number, 10);
      if (isNaN(num)) return printError('Task number must be an integer');
      if (!VALID_STATUSES.includes(status)) {
        return printError(`Invalid status: ${status}. Must be one of: ${VALID_STATUSES.join(', ')}`);
      }
      const hook = resolveStatusHookFlags(status, opts);
      if ('error' in hook) return printError(hook.error);
      const project = await requireProject();
      const result = await patch<{
        success: boolean;
        error?: string;
        hookWarning?: string;
        waiting?: boolean;
        message?: string;
        endedChats?: string[];
      }>(`/api/tasks/${num}/status${projectQuery(project)}`, { status, ...hook.body });
      if (!result.success) return printError(result.error || 'Failed to set status');
      if (result.waiting) return printJson({ success: true, waiting: true, message: result.message });
      printJson({
        success: true,
        status: STATUS_LABELS[status] || status,
        hookWarning: result.hookWarning,
        ...(result.endedChats && { endedChats: result.endedChats }),
      });
    });

  task
    .command('bulk-set-status')
    .description('Set status on multiple tasks in parallel')
    .argument('<status>', 'new status (todo|in_progress|in_review|done)')
    .argument('<numbers...>', 'task numbers (space-separated)')
    .option('--run-hook', "run this transition's configured hook for every task, no dialog")
    .option('--skip-hook', 'skip the hook for this transition (continue/review/done) on every task')
    .option('--hook-command <cmd>', 'run this command instead of the configured hook for every task')
    .option(SANDBOX_FLAG, HOOK_SANDBOX_HELP)
    .action(async (status: string, numberArgs: string[], opts: HookFlags) => {
      if (!VALID_STATUSES.includes(status)) {
        return printError(`Invalid status: ${status}. Must be one of: ${VALID_STATUSES.join(', ')}`);
      }
      const numbers: number[] = [];
      for (const arg of numberArgs) {
        const n = parseInt(arg, 10);
        if (isNaN(n)) return printError(`Task number must be an integer: ${arg}`);
        numbers.push(n);
      }
      const hook = resolveStatusHookFlags(status, opts);
      if ('error' in hook) return printError(hook.error);
      const project = await requireProject();
      const results = await Promise.allSettled(
        numbers.map((n) =>
          patch<{ success: boolean; error?: string; hookWarning?: string; endedChats?: string[] }>(
            `/api/tasks/${n}/status${projectQuery(project)}`,
            { status, ...hook.body },
          ).then((r) => ({ taskNumber: n, ...r })),
        ),
      );
      const succeeded: number[] = [];
      const failed: Array<{ taskNumber: number; error: string }> = [];
      const endedChats: string[] = [];
      results.forEach((r, i) => {
        const taskNumber = numbers[i];
        if (r.status === 'rejected') {
          failed.push({ taskNumber, error: r.reason instanceof Error ? r.reason.message : String(r.reason) });
        } else if (!r.value.success) {
          failed.push({ taskNumber, error: r.value.error || 'Failed to set status' });
        } else {
          succeeded.push(taskNumber);
          endedChats.push(...(r.value.endedChats ?? []));
        }
      });
      printJson({
        success: failed.length === 0,
        status: STATUS_LABELS[status] || status,
        succeeded,
        failed,
        ...(endedChats.length > 0 && { endedChats }),
      });
    });

  task
    .command('set-name')
    .description('Rename a task')
    .argument('<number>', 'task number')
    .argument('<name...>', 'new name')
    .action(async (number: string, nameParts: string[]) => {
      const num = parseInt(number, 10);
      const name = nameParts.join(' ');
      if (isNaN(num) || !name) return printError('Usage: ouijit task set-name <number> <name>');
      const project = await requireProject();
      const result = await patch(`/api/tasks/${num}/name${projectQuery(project)}`, { name });
      printJson(result);
    });

  task
    .command('set-description')
    .description('Set task description')
    .argument('<number>', 'task number')
    .argument('<text...>', 'description text, or - to read it from stdin')
    .action(async (number: string, textParts: string[]) => {
      const num = parseInt(number, 10);
      const desc = await readBody(textParts.join(' '));
      if (isNaN(num) || !desc) return printError('Usage: ouijit task set-description <number> <text>');
      const project = await requireProject();
      const result = await patch(`/api/tasks/${num}/description${projectQuery(project)}`, { description: desc });
      printJson(result);
    });

  task
    .command('set-merge-target')
    .description('Set merge target branch')
    .argument('<number>', 'task number')
    .argument('<branch>', 'target branch')
    .action(async (number: string, branch: string) => {
      const num = parseInt(number, 10);
      if (isNaN(num)) return printError('Task number must be an integer');
      const project = await requireProject();
      const result = await patch(`/api/tasks/${num}/merge-target${projectQuery(project)}`, { mergeTarget: branch });
      printJson(result);
    });

  task
    .command('trash')
    .description(
      "Move a task to the trash: its branch, description and chats are kept, its worktree's uncommitted changes saved, and the worktree sent to the system Trash",
    )
    .argument('<number>', 'task number')
    .option('--permanent', 'delete it for good instead, branch and unmerged commits included')
    .action(async (number: string, opts: { permanent?: boolean }) => {
      const num = parseInt(number, 10);
      if (isNaN(num)) return printError('Task number must be an integer');
      const project = await requireProject();
      const query = projectQuery(project) + (opts.permanent ? '&permanent=1' : '');
      printJson(await del(`/api/tasks/${num}${query}`));
    });

  task
    .command('restore')
    .description('Bring a task back from the trash, with its worktree and the changes it had uncommitted')
    .argument('<number>', 'task number')
    .action(async (number: string) => {
      const num = parseInt(number, 10);
      if (isNaN(num)) return printError('Task number must be an integer');
      const project = await requireProject();
      printJson(await post(`/api/tasks/${num}/restore${projectQuery(project)}`, {}));
    });
}
