/**
 * Searching a tracker, as the CLI and the palette ask it: one result of up to
 * `limit` rows, fetched a page at a time. Runtime leaf.
 */

export const SEARCH_DEFAULT_LIMIT = 30;
/** GitHub's search returns at most the first thousand matches of a query. */
export const SEARCH_MAX_LIMIT = 1000;
/** A hundred pull requests with their check rollups is past what GitHub answers before it times out. */
const PAGE_SIZE = 50;

/** `total` counts every match; `truncated` says there were more than came back. */
export interface SearchResults<T> {
  items: T[];
  total: number;
  truncated: boolean;
}

/** GitHub stops offering a next page at its cap, so a count past what came back also means more. */
export function searchResults<T>(items: T[], total: number, hasMore: boolean): SearchResults<T> {
  return { items, total: Math.max(total, items.length), truncated: hasMore || total > items.length };
}

export interface SearchPage<N> {
  nodes: N[];
  total: number;
  next: string | null;
}

/** Pages through a search until it has `limit` nodes or there are no more. */
export async function collectPages<N>(
  limit: number,
  page: (first: number, after: string | undefined) => Promise<SearchPage<N>>,
): Promise<SearchPage<N>> {
  let current = await page(Math.min(limit, PAGE_SIZE), undefined);
  const nodes = [...current.nodes];
  while (current.next && nodes.length < limit) {
    current = await page(Math.min(limit - nodes.length, PAGE_SIZE), current.next);
    nodes.push(...current.nodes);
  }
  return { nodes, total: current.total, next: current.next };
}
