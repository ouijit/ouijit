/**
 * CLI hook commands — CRUD for script hooks via REST API.
 */

import type { Command } from 'commander';
import { get, put, del, projectQuery } from '../api';
import { printJson, printError, readBody } from '../output';
import { CHAT_HOOK_TYPES } from '../../chat/preferences';
import { SANDBOX_FLAG, parseSandboxFlag, sandboxFlagHelp } from '../sandboxFlag';
import { SANDBOXABLE_HOOK_TYPES, isActiveSandbox } from '../../sandbox/types';

const VALID_HOOK_TYPES = ['start', 'continue', 'run', 'review', 'done', 'editor'];

function validateHookType(type: string, chat?: boolean): string {
  const valid: readonly string[] = chat ? CHAT_HOOK_TYPES : VALID_HOOK_TYPES;
  if (!valid.includes(type)) {
    return printError(`Invalid ${chat ? 'chat ' : ''}hook type: ${type}. Must be one of: ${valid.join(', ')}`);
  }
  return type;
}

const CHAT_FLAG_HELP = 'a chat hook: what the move does to a task that opened as a chat';

export function registerHookCommands(parent: Command, requireProject: () => Promise<string>) {
  const hook = parent
    .command('hook')
    .description('Manage script hooks')
    .addHelpText(
      'after',
      `
Hook types: start, continue, run, review, done, editor
Chat hook types (--chat): start, continue, review, done

Examples:
  ouijit hook list
  ouijit hook set start --name "Install deps" --command "npm install"
  ouijit hook set start --name "Claude" --command "claude" --sandbox custom
  ouijit hook set review --chat --script "npm test" --message "Review your diff against the task"
  ouijit hook get review
  ouijit hook delete done`,
    );

  hook
    .command('list')
    .description('List all hooks')
    .option('--chat', CHAT_FLAG_HELP)
    .action(async (opts: { chat?: boolean }) => {
      const project = await requireProject();
      printJson(await get(`/api/${opts.chat ? 'chat-hooks' : 'hooks'}${projectQuery(project)}`));
    });

  hook
    .command('get')
    .description('Get hook by type')
    .argument('<type>', `hook type (${VALID_HOOK_TYPES.join('|')})`)
    .option('--chat', CHAT_FLAG_HELP)
    .action(async (type: string, opts: { chat?: boolean }) => {
      const t = validateHookType(type, opts.chat);
      const project = await requireProject();
      const hooks = await get<Record<string, unknown>>(
        `/api/${opts.chat ? 'chat-hooks' : 'hooks'}${projectQuery(project)}`,
      );
      printJson(hooks[t] || null);
    });

  hook
    .command('set')
    .description('Create or update a hook')
    .argument('<type>', `hook type (${VALID_HOOK_TYPES.join('|')})`)
    .option('--name <name>', 'hook name')
    .option('--command <cmd>', 'hook command')
    .option('--description <desc>', 'hook description, or - to read it from stdin')
    .option('--restart-if-running', 'run hook only: restart the command if it is already running in the task')
    .option(
      SANDBOX_FLAG,
      sandboxFlagHelp(
        'start, continue, review, done: the sandbox the hook runs in; with --chat, default follows the project',
      ),
    )
    .option('--chat', CHAT_FLAG_HELP)
    .option('--script <cmd>', 'with --chat: run in a runner on the task\'s chat card first; "" for none')
    .option(
      '--message <text>',
      'with --chat: then sent to the task\'s chat, with $OUIJIT_ variables filled in; - reads stdin, "" for none',
    )
    .action(
      async (
        type: string,
        opts: {
          name?: string;
          command?: string;
          description?: string;
          restartIfRunning?: boolean;
          sandbox?: string;
          chat?: boolean;
          script?: string;
          message?: string;
        },
      ) => {
        const t = validateHookType(type, opts.chat);
        if (opts.chat) {
          if (opts.name || opts.command || opts.description || opts.restartIfRunning) {
            return printError('A chat hook takes --script, --message and --sandbox');
          }
          if (opts.script === undefined && opts.message === undefined && opts.sandbox === undefined) {
            return printError('Give --script, --message, --sandbox, or any of them');
          }
          const parsed = opts.sandbox === 'default' ? { sandbox: 'default' } : parseSandboxFlag(opts.sandbox);
          if ('error' in parsed) return printError(parsed.error);
          const project = await requireProject();
          printJson(
            await put(`/api/chat-hooks/${t}${projectQuery(project)}`, {
              ...(opts.script !== undefined && { script: opts.script }),
              ...(opts.message !== undefined && { message: await readBody(opts.message) }),
              ...(parsed.sandbox && { sandbox: parsed.sandbox }),
            }),
          );
          return;
        }
        if (opts.script !== undefined || opts.message !== undefined) {
          return printError('--script and --message are for a chat hook: add --chat');
        }
        if (!opts.name || !opts.command) return printError('Give --name and --command');
        // restartIfRunning only affects the run hook (the only hook surfaced as a
        // runner). Reject it elsewhere so it can't persist an inert, misleading flag.
        if (opts.restartIfRunning && t !== 'run') {
          return printError('--restart-if-running is only valid for the run hook');
        }
        const parsed = parseSandboxFlag(opts.sandbox);
        if ('error' in parsed) return printError(parsed.error);
        const { sandbox } = parsed;
        if (isActiveSandbox(sandbox) && !SANDBOXABLE_HOOK_TYPES.includes(t)) {
          return printError(`--sandbox is only valid for the ${SANDBOXABLE_HOOK_TYPES.join(', ')} hooks`);
        }
        const project = await requireProject();
        const result = await put(`/api/hooks/${t}${projectQuery(project)}`, {
          name: opts.name,
          command: opts.command,
          ...(opts.description && { description: await readBody(opts.description) }),
          ...(opts.restartIfRunning && { restartIfRunning: true }),
          ...(sandbox && { sandbox }),
        });
        printJson(result);
      },
    );

  hook
    .command('delete')
    .description('Delete a hook')
    .argument('<type>', `hook type (${VALID_HOOK_TYPES.join('|')})`)
    .option('--chat', CHAT_FLAG_HELP)
    .action(async (type: string, opts: { chat?: boolean }) => {
      const t = validateHookType(type, opts.chat);
      const project = await requireProject();
      printJson(await del(`/api/${opts.chat ? 'chat-hooks' : 'hooks'}/${t}${projectQuery(project)}`));
    });
}
