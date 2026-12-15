/**
 * CLI pull request commands — find pull requests, read one, and link one to a
 * task, via the REST API. Reads go through the app's own `gh`, so they work
 * from a sandbox that cannot reach the user's GitHub credentials.
 */

import type { Command } from 'commander';
import { get, post, put, del } from '../api';
import { printJson, readBody } from '../output';
import { limitOption, printSearch, type SearchOptions } from '../search';

export function registerPrCommands(parent: Command, requireProject: () => Promise<string>) {
  const pr = parent
    .command('pr')
    .description('Find pull requests and link them to tasks')
    .addHelpText(
      'after',
      `
Examples:
  ouijit pr list
  ouijit pr list --state merged --author sbysb
  ouijit pr search "sandbox in:title"
  ouijit pr view 42
  ouijit pr link 42 --task 7`,
    );

  limitOption(
    pr
      .command('list')
      .description('List pull requests, most recently updated first')
      .option('--state <state>', 'open, closed (merged included), merged, or all', 'open')
      .option('--author <login>', 'a GitHub login, or @me'),
  ).action(async (options: SearchOptions) => {
    await printSearch('pulls', await requireProject(), options, 'pullRequests');
  });

  limitOption(
    pr
      .command('search')
      .description('Search pull requests in every state, with GitHub search syntax')
      .argument('<query>', 'words, a number, or qualifiers like label:bug, review-requested:@me, merged:>2026-12-01')
      .option('--state <state>', 'open, closed (merged included), merged, or all', 'all')
      .option('--author <login>', 'a GitHub login, or @me'),
  ).action(async (query: string, options: SearchOptions) => {
    await printSearch('pulls', await requireProject(), { ...options, q: query }, 'pullRequests');
  });

  pr.command('view')
    .description('Show one pull request with its threads, timeline, and checks')
    .argument('<number>', 'pull request number')
    .action(async (number: string) => {
      const project = await requireProject();
      printJson(await get(`/api/pulls/${encodeURIComponent(number)}?project=${encodeURIComponent(project)}`));
    });

  // ── Review drafts ───────────────────────────────────────────────────
  // Comments staged locally against a pull request, held until a person sends
  // them as one review. Writing them from here is what lets a reviewing agent
  // hand you its findings without anything reaching GitHub under your name:
  // the send is still a press in the app.
  const draft = pr
    .command('draft')
    .description('Write review comments into the pending review, without sending them')
    .addHelpText(
      'after',
      `
Examples:
  ouijit pr draft list 42
  ouijit pr draft add 42 --file src/api.ts --line 88 --body "this can throw"
  claude -p "review the diff" | ouijit pr draft add 42 --file src/api.ts --line 88 --body - --origin claude`,
    );

  draft
    .command('list')
    .description('List the unsent review comments on a pull request')
    .argument('<number>', 'pull request number')
    .action(async (number: string) => {
      const project = await requireProject();
      printJson(await get(`/api/pulls/${encodeURIComponent(number)}/drafts?project=${encodeURIComponent(project)}`));
    });

  draft
    .command('add')
    .description('Add an unsent review comment')
    .argument('<number>', 'pull request number')
    .requiredOption('--file <path>', 'file the comment is about, as it appears in the diff')
    .requiredOption('--line <number>', 'line within that file')
    .requiredOption('--body <text>', 'comment text, or - to read stdin')
    .option('--side <side>', 'RIGHT for the new version, LEFT for the old one', 'RIGHT')
    .option('--start-line <number>', 'first line, when the comment spans a range')
    .option('--origin <name>', 'who wrote it, shown beside the comment', 'cli')
    .action(
      async (
        number: string,
        options: { file: string; line: string; body: string; side: string; startLine?: string; origin: string },
      ) => {
        const project = await requireProject();
        printJson(
          await post(`/api/pulls/${encodeURIComponent(number)}/drafts?project=${encodeURIComponent(project)}`, {
            path: options.file,
            line: parseInt(options.line, 10),
            side: options.side.toUpperCase() === 'LEFT' ? 'LEFT' : 'RIGHT',
            ...(options.startLine ? { startLine: parseInt(options.startLine, 10) } : {}),
            body: await readBody(options.body),
            origin: options.origin,
          }),
        );
      },
    );

  draft
    .command('discard')
    .description('Delete an unsent review comment')
    .argument('<number>', 'pull request number')
    .argument('<id>', 'draft id, from `pr draft list`')
    .action(async (number: string, id: string) => {
      const project = await requireProject();
      printJson(
        await del(
          `/api/pulls/${encodeURIComponent(number)}/drafts/${encodeURIComponent(id)}?project=${encodeURIComponent(project)}`,
        ),
      );
    });

  // ── Lens ────────────────────────────────────────────────────────────
  const lens = pr
    .command('lens')
    .description('Write the lens shown in the Code pane')
    .addHelpText(
      'after',
      `
Shape, on stdin:
  {"headSha": "<sha>", "groups": [
    {"title": "Draft storage",
     "summary": "Where an unsent comment lives",
     "slices": [{"path": "src/github/service.ts", "ranges": [[329, 388]]},
                {"path": "src/db/repos/reviewDraftRepo.ts"}]}
  ]}

Ranges are new-file line numbers, the same anchoring drafts use, and select
whole hunks — a range touching any line of a hunk takes it entire. Omit
"ranges" to claim the whole file. Hunks no group claims are still shown, in a
trailing group: a lens can reorder and split a diff but never hide part of it.

Examples:
  ouijit pr lens get 42
  ouijit pr lens set 42 --body -
  ouijit pr lens clear 42`,
    );

  lens
    .command('get')
    .description('Show the lens stored for a pull request')
    .argument('<number>', 'pull request number')
    .requiredOption('--head-sha <sha>', 'head commit the lens must describe')
    .action(async (number: string, options: { headSha: string }) => {
      const project = await requireProject();
      printJson(
        await get(
          `/api/pulls/${encodeURIComponent(number)}/lens?project=${encodeURIComponent(project)}&headSha=${encodeURIComponent(options.headSha)}`,
        ),
      );
    });

  lens
    .command('set')
    .description('Write the lens for a pull request')
    .argument('<number>', 'pull request number')
    .requiredOption('--body <json>', 'the lens as JSON, or - to read stdin')
    .action(async (number: string, options: { body: string }) => {
      const project = await requireProject();
      const raw = await readBody(options.body);
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        throw new Error('Body is not valid JSON');
      }
      printJson(
        await put(`/api/pulls/${encodeURIComponent(number)}/lens?project=${encodeURIComponent(project)}`, parsed),
      );
    });

  lens
    .command('clear')
    .description('Delete the lens stored for a pull request')
    .argument('<number>', 'pull request number')
    .action(async (number: string) => {
      const project = await requireProject();
      printJson(await del(`/api/pulls/${encodeURIComponent(number)}/lens?project=${encodeURIComponent(project)}`));
    });

  pr.command('link')
    .description('Link a pull request to a task')
    .argument('<number>', 'pull request number')
    .requiredOption('--task <number>', 'task number to link it to')
    .action(async (number: string, options: { task: string }) => {
      const project = await requireProject();
      const taskNumber = parseInt(options.task, 10);
      printJson(
        await post(`/api/pulls/${encodeURIComponent(number)}/link?project=${encodeURIComponent(project)}`, {
          taskNumber,
        }),
      );
    });
}
