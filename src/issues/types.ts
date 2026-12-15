/**
 * Issue shapes that are not a vendor's.
 *
 * The Issues list holds GitHub issues and Linear issues in the same groups, so
 * the row, the group and the timeline entry are declared here and both sources
 * map onto them. Runtime leaf, like `github/types.ts`.
 */

export type IssueSource = 'github' | 'linear';

export type TimelineItemKind = 'comment' | 'review' | 'commit' | 'event';

export interface TimelineItem {
  id: string;
  kind: TimelineItemKind;
  author: string;
  authorAvatarUrl?: string;
  body: string;
  createdAt: string;
  url?: string;
  /** REST id of a comment, which is what deleting one takes. */
  databaseId?: number | null;
  /** GitHub's own answer on whether this viewer may delete it. */
  viewerCanDelete?: boolean;
  /** For reviews: APPROVED / CHANGES_REQUESTED / COMMENTED / DISMISSED. */
  reviewState?: string;
  /** For events: 'merged', 'closed', 'reopened', … */
  eventType?: string;
}

/**
 * One row of the Issues list, from either source.
 *
 * `key` addresses the issue in its own store — a GitHub issue number, a Linear
 * issue id — and `identifier` is what the row prints: `#299`, `ENG-231`.
 */
export interface IssueRow {
  source: IssueSource;
  key: string;
  identifier: string;
  title: string;
  updatedAt: string;
  author: string;
  authorAvatarUrl?: string;
  /** Phosphor icon name, with a class tint or an exact colour behind it. */
  icon: string;
  tone?: string;
  iconColor?: string;
  /** Task number linked to this issue, when there is one. */
  taskNumber?: number;
}

/** A list behind a group with more to fetch, named in its own source's terms. */
export type IssuePage = { source: 'github'; group: 'assigned' | 'open' } | { source: 'linear'; group: LinearListGroup };

type LinearListGroup = 'triage' | 'started' | 'assigned' | 'cycle';

export interface IssueGroup {
  label: string;
  rows: IssueRow[];
  /**
   * The lists that have a page after the rows here. Assigned to you is fed by
   * both sources, so it can have two.
   */
  more: IssuePage[];
}

export const SEARCH_DEFAULT_LIMIT = 30;
export const SEARCH_MAX_LIMIT = 100;

/** The first page of a search: `total` counts every match, `truncated` says there were more than came back. */
export interface SearchResults<T> {
  items: T[];
  total: number;
  truncated: boolean;
}

export function searchResults<T>(items: T[], total: number, hasNextPage: boolean): SearchResults<T> {
  return { items, total: Math.max(total, items.length), truncated: hasNextPage };
}
