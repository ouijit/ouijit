/**
 * CLI Linear commands — list and search this project's issues, read one,
 * link one to a task, and stage a comment for a person to send.
 *
 * There is no `linear state`. Moving an issue is a person pressing a control on
 * an issue they are looking at; the same command in a task terminal is an agent
 * moving a ticket a team is watching, which is what drafts exist to prevent.
 */

import type { Command } from 'commander';
import { get, post, del } from '../api';
import { printJson, readBody } from '../output';
import { limitOption, noteCapped, printSearch } from '../search';

export function registerLinearCommands(parent: Command, requireProject: () => Promise<string>) {
  const linear = parent
    .command('linear')
    .description('Inspect Linear issues and comment on them')
    .addHelpText(
      'after',
      `
Examples:
  ouijit linear list
  ouijit linear search "onboarding email"
  ouijit linear view ENG-214`,
    );

  linear
    .command('list')
    .description("This project's Linear issues, in the groups the panel shows")
    .action(async () => {
      const project = await requireProject();
      const groups = await get<{ next?: Record<string, string | null> } | null>(
        `/api/linear/issues?project=${encodeURIComponent(project)}`,
      );
      printJson(groups);
      const capped = Object.entries(groups?.next ?? {})
        .filter(([, cursor]) => cursor)
        .map(([group]) => group);
      if (capped.length)
        noteCapped(`${capped.join(', ')} hold more issues than shown. Use ouijit linear search to find one.`);
    });

  limitOption(
    linear
      .command('search')
      .description("Search this project's Linear issues in every state, by title, description, and identifier")
      .argument('<term>', 'what to search for'),
  ).action(async (term: string, options: { limit?: string }) => {
    await printSearch('linear/search', await requireProject(), { ...options, search: term }, 'issues');
  });

  linear
    .command('view')
    .description('Show one issue with its comments and workflow states')
    .argument('<identifier>', 'issue identifier, e.g. ENG-214')
    .action(async (identifier: string) => {
      const project = await requireProject();
      printJson(
        await get(`/api/linear/issues/${encodeURIComponent(identifier)}?project=${encodeURIComponent(project)}`),
      );
    });

  const draft = linear
    .command('draft')
    .description('Write comments on an issue, without sending them')
    .addHelpText(
      'after',
      `
Examples:
  ouijit linear draft list ENG-214
  ouijit linear draft add ENG-214 --body "the retry loop drops the last error"
  claude -p "summarise the fix" | ouijit linear draft add ENG-214 --body - --origin claude`,
    );

  draft
    .command('list')
    .description('List the unsent comments on an issue')
    .argument('<identifier>', 'issue identifier')
    .action(async (identifier: string) => {
      const project = await requireProject();
      printJson(
        await get(`/api/linear/issues/${encodeURIComponent(identifier)}/drafts?project=${encodeURIComponent(project)}`),
      );
    });

  draft
    .command('add')
    .description('Add an unsent comment')
    .argument('<identifier>', 'issue identifier')
    .requiredOption('--body <text>', 'comment text, or - to read stdin')
    .option('--origin <name>', 'who wrote it, shown beside the comment', 'cli')
    .action(async (identifier: string, options: { body: string; origin: string }) => {
      const project = await requireProject();
      printJson(
        await post(
          `/api/linear/issues/${encodeURIComponent(identifier)}/drafts?project=${encodeURIComponent(project)}`,
          { body: await readBody(options.body), origin: options.origin },
        ),
      );
    });

  draft
    .command('discard')
    .description('Delete an unsent comment')
    .argument('<identifier>', 'issue identifier')
    .argument('<id>', 'draft id, from `linear draft list`')
    .action(async (identifier: string, id: string) => {
      const project = await requireProject();
      printJson(
        await del(
          `/api/linear/issues/${encodeURIComponent(identifier)}/drafts/${encodeURIComponent(id)}?project=${encodeURIComponent(project)}`,
        ),
      );
    });
}
