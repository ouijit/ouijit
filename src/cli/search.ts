import type { Command } from 'commander';
import { get } from './api';
import { printJson } from './output';
import { SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT } from '../issues/types';

export interface SearchOptions {
  state?: string;
  author?: string;
  assignee?: string;
  label?: string;
  limit?: string;
}

export function limitOption(command: Command): Command {
  return command.option(
    '--limit <n>',
    `how many to return, at most ${SEARCH_MAX_LIMIT} (default ${SEARCH_DEFAULT_LIMIT})`,
  );
}

/** On stderr, which an agent sees even when it pipes the JSON through jq. */
export function noteCapped(message: string): void {
  process.stderr.write(`ouijit: ${message}\n`);
}

/** Runs a search route and prints what it found, saying so when it was capped. */
export async function printSearch(
  route: string,
  project: string,
  options: SearchOptions & { q?: string },
  items: string,
): Promise<void> {
  const params = new URLSearchParams({ project });
  for (const [key, value] of Object.entries(options)) {
    if (value != null) params.set(key, value);
  }
  const result = await get<{ total: number; truncated: boolean } & Record<string, unknown>>(`/api/${route}?${params}`);
  printJson(result);
  if (result.truncated) {
    const shown = (result[items] as unknown[]).length;
    noteCapped(
      `showing ${shown} of ${result.total} matches. Narrow the search, or raise --limit (at most ${SEARCH_MAX_LIMIT}).`,
    );
  }
}
