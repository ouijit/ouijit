/**
 * Searching a tracker, as the CLI and the palette ask it: one result of up to
 * `limit` rows, fetched a page at a time. Runtime leaf.
 */

export const SEARCH_DEFAULT_LIMIT = 30;
/** GitHub's search returns at most the first thousand matches of a query. */
export const SEARCH_MAX_LIMIT = 1000;
/** A hundred pull requests with their check rollups is past what GitHub answers before it times out. */
const PAGE_SIZE = 50;

/** `total` counts every match, or is null where the tracker can't say; `truncated` says there were more than came back. */
export interface SearchResults<T> {
  items: T[];
  total: number | null;
  truncated: boolean;
}

/** GitHub stops offering a next page at its cap, so a count past what came back also means more. */
export function searchResults<T>(items: T[], total: number | null, hasMore: boolean): SearchResults<T> {
  if (total == null) return { items, total: hasMore ? null : items.length, truncated: hasMore };
  return { items, total: Math.max(total, items.length), truncated: hasMore || total > items.length };
}

export interface SearchPage<N> {
  nodes: N[];
  total: number | null;
  next: string | null;
}

/**
 * Pages through a search until it has `limit` nodes or there are no more. A
 * cursor is an offset into a list that moves as rows are updated, so a row
 * can come round twice; it is kept once.
 */
export async function collectPages<N>(
  limit: number,
  key: (node: N) => string | number,
  page: (first: number, after: string | undefined) => Promise<SearchPage<N>>,
): Promise<SearchPage<N>> {
  const nodes = new Map<string | number, N>();
  let current: SearchPage<N> | null = null;
  do {
    current = await page(Math.min(limit - nodes.size, PAGE_SIZE), current?.next ?? undefined);
    for (const node of current.nodes) if (!nodes.has(key(node))) nodes.set(key(node), node);
  } while (current.next && nodes.size < limit);
  return { nodes: [...nodes.values()].slice(0, limit), total: current.total, next: current.next };
}
