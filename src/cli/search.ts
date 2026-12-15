import type { Command } from 'commander';
import { get } from './api';
import { printJson } from './output';
import { SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT } from '../issues/search';

export interface SearchOptions {
  state?: string;
  author?: string;
  assignee?: string;
  label?: string[];
  base?: string;
  head?: string;
  search?: string;
  limit?: string;
}

export function limitOption(command: Command): Command {
  return command.option(
    '-L, --limit <n>',
    `maximum number to fetch, up to ${SEARCH_MAX_LIMIT} (default ${SEARCH_DEFAULT_LIMIT})`,
  );
}

/** The filters `gh pr list` and `gh issue list` take, under the same names. */
export function githubFilters(command: Command, kind: 'pr' | 'issue', state: string): Command {
  const states = kind === 'pr' ? '{open|closed|merged|all}' : '{open|closed|all}';
  command
    .option('-s, --state <state>', `filter by state: ${states}`, state)
    .option('-A, --author <login>', 'filter by author, or @me')
    .option('-a, --assignee <login>', 'filter by assignee, or @me')
    .option('-l, --label <name>', 'filter by label; repeat for several, all of which must match', collect, []);
  if (kind === 'pr') {
    command
      .option('-B, --base <branch>', 'filter by base branch')
      .option('-H, --head <branch>', 'filter by head branch');
  }
  return limitOption(command);
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/** On stderr, which an agent sees even when it pipes the JSON through jq. */
export function noteCapped(message: string): void {
  process.stderr.write(`ouijit: ${message}\n`);
}

/** Runs a search route and prints what it found, saying so when it was capped. */
export async function printSearch(
  route: string,
  project: string,
  options: SearchOptions,
  items: string,
): Promise<void> {
  const { search, ...filters } = options;
  const params = new URLSearchParams({ project });
  for (const [key, value] of Object.entries({ ...filters, q: search })) {
    for (const one of [value ?? []].flat()) params.append(key, one);
  }
  const result = await get<{ total: number | null; truncated: boolean } & Record<string, unknown>>(
    `/api/${route}?${params}`,
  );
  printJson(result);
  if (result.truncated) {
    const shown = (result[items] as unknown[]).length;
    const showing =
      result.total == null ? `showing ${shown}; more matched` : `showing ${shown} of ${result.total} matches`;
    noteCapped(
      shown < SEARCH_MAX_LIMIT
        ? `${showing}. Raise --limit (up to ${SEARCH_MAX_LIMIT}) to fetch more, or narrow the search.`
        : `${showing}, as many as search returns. Narrow the search to reach the rest.`,
    );
  }
}
