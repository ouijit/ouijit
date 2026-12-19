/**
 * Ouijit CLI — manage tasks, hooks, tags, and projects from the command line.
 *
 * Communicates with the running Electron app via its REST API.
 * All commands output JSON to stdout. Errors go to stderr with non-zero exit.
 */

import { Command } from 'commander';
import { ApiError } from './api';
import { requireProject } from './detect';
import { forbiddenMessage, printError } from './output';
import { registerTaskCommands } from './commands/task';
import { registerHookCommands } from './commands/hook';
import { registerTagCommands } from './commands/tag';
import { registerChatCommands } from './commands/chat';
import { registerProjectCommands } from './commands/project';
import { registerScriptCommands } from './commands/script';
import { registerSandboxCommands } from './commands/sandbox';
import { registerThemeCommands } from './commands/theme';
import { registerSettingsCommands } from './commands/settings';
import { registerPrCommands } from './commands/pr';
import { registerLinearCommands } from './commands/linear';
import { registerIssueCommands } from './commands/issue';
import { registerTerminalCommands } from './commands/terminal';
import { registerSessionCommands } from './commands/session';
import { registerDiffCommands } from './commands/diff';
import { registerPanelCommands } from './commands/panel';
import { registerLinkCommands } from './commands/link';
import { registerAskCommands } from './commands/ask';
import { registerTrashCommands } from './commands/trash';
import { registerUpdateCommand } from './commands/update';

// The Linux launcher runs this with the app's own Electron as node; a command
// it spawns that inherited the variable would start as node too.
delete process.env['ELECTRON_RUN_AS_NODE'];

const program = new Command();

program
  .name('ouijit')
  .description('Manage tasks, hooks, tags, and projects from the command line.\nAll commands output JSON to stdout.')
  .option('--project <path>', 'override project path detection')
  .addHelpText(
    'after',
    `
Examples:
  ouijit task create "Fix login bug"
  ouijit task list
  ouijit task set-status 5 in_review
  ouijit hook set start --name "Install" --command "npm install"
  ouijit tag add bug
  ouijit pr list`,
  );

const project = () => requireProject(program.opts<{ project?: string }>().project);

registerTaskCommands(program, project);
registerTrashCommands(program, project);
registerHookCommands(program, project);
registerSessionCommands(program, project);
registerTerminalCommands(program, project);
registerTagCommands(program);
registerChatCommands(program, project);
registerProjectCommands(program, project);
registerScriptCommands(program, project);
registerSandboxCommands(program);
registerPrCommands(program, project);
registerLinearCommands(program, project);
registerIssueCommands(program, project);
registerDiffCommands(program, project);
registerPanelCommands(program);
registerLinkCommands(program, project);
registerAskCommands(program);
registerThemeCommands(program);
registerSettingsCommands(program, project);
registerUpdateCommand(program);

// Command actions are async; parse() would let an API rejection surface as an
// uncaught error with a raw stack trace. parseAsync + a single catch turns any
// failure into a clean stderr message and a non-zero exit. `from: 'node'`
// because under Electron commander would otherwise take argv[1], the script,
// for the first argument.
program.parseAsync(process.argv, { from: 'node' }).catch((err: unknown) => {
  if (err instanceof ApiError) {
    if (err.status === 403) {
      return printError(forbiddenMessage(err.message, process.argv.slice(2)));
    }
    return printError(err.status > 0 ? `${err.message} (HTTP ${err.status})` : err.message);
  }
  return printError(err instanceof Error ? err.message : String(err));
});
