import type { Command } from 'commander';
import { get, post } from '../api';
import { printJson } from '../output';
import { githubFilters, printSearch, type SearchOptions } from '../search';

export function registerIssueCommands(parent: Command, requireProject: () => Promise<string>) {
  const issue = parent
    .command('issue')
    .description("Find this project's GitHub issues and link them to tasks")
    .addHelpText(
      'after',
      `
Examples:
  ouijit issue list --assignee @me
  ouijit issue search "crash on launch" --state all
  ouijit issue view 214
  ouijit issue link 214 --task 7`,
    );

  githubFilters(issue.command('list').description('List GitHub issues, most recently updated first'), 'issue', 'open')
    .option('-S, --search <query>', 'search issues with GitHub search syntax')
    .action(async (options: SearchOptions) => {
      await printSearch('issues', await requireProject(), options, 'issues');
    });

  githubFilters(
    issue
      .command('search')
      .description('Search GitHub issues in every state, with GitHub search syntax')
      .argument('<query>', 'words, a number, or qualifiers like in:title, no:assignee, closed:>2026-12-01'),
    'issue',
    'all',
  ).action(async (query: string, options: SearchOptions) => {
    await printSearch('issues', await requireProject(), { ...options, search: query }, 'issues');
  });

  issue
    .command('view')
    .description('Show one GitHub issue with its body and comments')
    .argument('<number>', 'issue number')
    .action(async (number: string) => {
      const project = await requireProject();
      printJson(await get(`/api/issues/${encodeURIComponent(number)}?project=${encodeURIComponent(project)}`));
    });

  issue
    .command('link')
    .description('Link a GitHub or Linear issue to a task')
    .argument('<issue>', 'a GitHub issue number, or a Linear identifier like ENG-214')
    .requiredOption('--task <number>', 'task number to link it to')
    .action(async (ref: string, options: { task: string }) => {
      const project = await requireProject();
      const route = /^\d+$/.test(ref) ? 'issues' : 'linear/issues';
      printJson(
        await post(`/api/${route}/${encodeURIComponent(ref)}/link?project=${encodeURIComponent(project)}`, {
          taskNumber: parseInt(options.task, 10),
        }),
      );
    });
}
