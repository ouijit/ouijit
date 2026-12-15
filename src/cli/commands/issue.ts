import type { Command } from 'commander';
import { get, post, listQuery, projectQuery } from '../api';
import { printJson, printList } from '../output';

export function registerIssueCommands(parent: Command, requireProject: () => Promise<string>) {
  const issue = parent.command('issue').description('Read GitHub issues and link issues to tasks');

  issue
    .command('list')
    .description("List the repository's GitHub issues, most recently updated first")
    .option('--state <state>', 'open (default), closed, or all')
    .option('--limit <n>', 'how many to fetch, up to 1000; default 30')
    .action(async (options: { state?: string; limit?: string }) => {
      const list = await get<{ total: number; truncated: boolean; issues: [] }>(
        `/api/issues${listQuery(await requireProject(), options)}`,
      );
      printList(list, list.issues.length);
    });

  issue
    .command('view')
    .description('Show one GitHub issue with its comments')
    .argument('<number>', 'issue number')
    .action(async (number: string) => {
      const project = await requireProject();
      printJson(await get(`/api/issues/${encodeURIComponent(number)}${projectQuery(project)}`));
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
