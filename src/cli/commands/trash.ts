import type { Command } from 'commander';
import { get, projectQuery } from '../api';
import { printJson } from '../output';

export function registerTrashCommands(parent: Command, requireProject: () => Promise<string>) {
  const trash = parent
    .command('trash')
    .description("Trashed tasks and Chat's trashed conversations, kept until deleted for good")
    .addHelpText(
      'after',
      `
Examples:
  ouijit trash list
  ouijit task restore 5
  ouijit chat restore home-1f2e`,
    );

  trash
    .command('list')
    .description("This project's trashed tasks and Chat's trashed conversations")
    .action(async () => {
      const project = await requireProject();
      printJson(await get(`/api/trash${projectQuery(project)}`));
    });
}
