/**
 * Linear's API, mapped onto our own types.
 *
 * SDK models cannot cross IPC — they are class instances, and structured clone
 * drops their methods — so everything is a plain object by the time it leaves
 * here. That is also what keeps `types.ts` a runtime leaf.
 */

import { LinearError, createLinearRequest } from './client';
import {
  CREATE_COMMENT_MUTATION,
  ISSUE_DETAIL_QUERY,
  ISSUE_GROUPS_QUERY,
  ISSUE_REF_QUERY,
  ISSUE_SEARCH_QUERY,
  SCOPE_OPTIONS_QUERY,
  SET_STATE_MUTATION,
  issueGroupQuery,
} from './queries';
import { scopeFilter } from './scope';
import type {
  LinearGroupFilter,
  LinearIssueDetail,
  LinearIssueGroups,
  LinearIssueRef,
  LinearIssueSummary,
  LinearRepoLabel,
  LinearScope,
  LinearTeam,
  LinearUser,
  LinearWorkflowState,
} from './types';
import type { TimelineItem } from '../issues/types';
import { SEARCH_DEFAULT_LIMIT, collectPages, searchResults, type SearchResults } from '../issues/search';

/** The same 50 the GitHub lists take. */
export const GROUP_LIMIT = 50;

// ── Raw shapes, as the documents select them ─────────────────────────

interface RawUser {
  id: string;
  name: string;
  displayName: string;
  avatarUrl?: string | null;
}

interface RawState {
  id: string;
  name: string;
  type: string;
  color: string;
  position?: number;
}

interface RawIssue {
  id: string;
  identifier: string;
  title: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  priority: number;
  priorityLabel: string;
  estimate?: number | null;
  branchName: string;
  state: RawState;
  team: { id: string; key: string; name: string };
  assignee?: RawUser | null;
  creator?: RawUser | null;
  cycle?: { id: string; number: number; name?: string | null } | null;
}

interface RawComment {
  id: string;
  body: string;
  createdAt: string;
  url: string;
  user?: RawUser | null;
}

type Nodes<T> = {
  nodes: Array<T | null> | null;
  pageInfo?: { hasNextPage: boolean; endCursor: string | null };
} | null;

function nextCursor(connection: Nodes<unknown>): string | null {
  return connection?.pageInfo?.hasNextPage ? (connection.pageInfo.endCursor ?? null) : null;
}

function list<T>(connection: Nodes<T>): T[] {
  return (connection?.nodes ?? []).filter((node): node is T => node != null);
}

// ── Reads ────────────────────────────────────────────────────────────

/** The teams and `repo` labels the connect row offers. */
export async function fetchScopeOptions(
  apiKey: string,
): Promise<{ teams: LinearTeam[]; repoLabels: LinearRepoLabel[] }> {
  const request = createLinearRequest(apiKey);
  const data = await request<{
    teams: Nodes<{ id: string; key: string; name: string; triageEnabled: boolean }>;
    issueLabels: Nodes<{ id: string; name: string }>;
  }>(SCOPE_OPTIONS_QUERY);

  return {
    teams: list(data.teams).map((team) => ({
      id: team.id,
      key: team.key,
      name: team.name,
      triageEnabled: team.triageEnabled,
    })),
    repoLabels: list(data.issueLabels).map((label) => ({ id: label.id, name: label.name })),
  };
}

/**
 * All four groups of the Issues list, under one scope.
 *
 * Exclusivity is applied here rather than in the filters: an issue belongs to
 * the first group that claims it, and "not in a list I have not fetched yet" is
 * not something a GraphQL filter can say.
 */
export async function fetchIssueGroups(
  apiKey: string,
  scope: LinearScope,
  teams: LinearTeam[],
): Promise<LinearIssueGroups> {
  const request = createLinearRequest(apiKey);
  const filter = scopeFilter(scope);
  const data = await request<{
    triage: Nodes<RawIssue>;
    started: Nodes<RawIssue>;
    assigned: Nodes<RawIssue>;
    cycle: Nodes<RawIssue>;
  }>(ISSUE_GROUPS_QUERY, { scope: filter, first: GROUP_LIMIT });

  const triage = list(data.triage).map(mapIssue);
  const started = list(data.started).map(mapIssue);
  const assigned = list(data.assigned).map(mapIssue);
  let cycle = list(data.cycle).map(mapIssue);
  let cycleNext = nextCursor(data.cycle);
  let cycleIsFallback = false;

  if (cycle.length === 0) {
    const fallback = await fetchIssueGroupPage(apiKey, scope, 'incomplete');
    cycle = fallback.issues;
    cycleNext = fallback.next;
    cycleIsFallback = true;
  }

  const claimed = new Set<string>();
  const take = (issues: LinearIssueSummary[]) => {
    const kept = issues.filter((issue) => !claimed.has(issue.id));
    for (const issue of kept) claimed.add(issue.id);
    return kept;
  };

  return {
    triage: take(triage),
    started: take(started),
    assigned: take(assigned),
    cycle: take(cycle),
    next: {
      triage: nextCursor(data.triage),
      started: nextCursor(data.started),
      assigned: nextCursor(data.assigned),
      cycle: cycleNext,
    },
    cycleIsFallback,
    // Triage is opt-in per team, and a team scope is one team: asking every
    // team in the workspace answers for teams this list never shows.
    triageEnabled: inScope(teams, scope).some((team) => team.triageEnabled),
  };
}

/**
 * One group, from `after` on. The rows are not kept apart from the other
 * groups here; the caller holds those, and drops a row one of them already has.
 */
export async function fetchIssueGroupPage(
  apiKey: string,
  scope: LinearScope,
  group: LinearGroupFilter,
  after?: string,
): Promise<{ issues: LinearIssueSummary[]; next: string | null }> {
  const request = createLinearRequest(apiKey);
  const data = await request<{ issues: Nodes<RawIssue> }>(issueGroupQuery(group), {
    scope: scopeFilter(scope),
    first: GROUP_LIMIT,
    ...(after && { after }),
  });
  return { issues: list(data.issues).map(mapIssue), next: nextCursor(data.issues) };
}

export async function searchIssues(
  apiKey: string,
  scope: LinearScope,
  term: string,
  limit = SEARCH_DEFAULT_LIMIT,
): Promise<SearchResults<LinearIssueSummary>> {
  const request = createLinearRequest(apiKey);
  const found = await collectPages<RawIssue>(
    limit,
    (issue) => issue.id,
    async (first, after) => {
      const data = await request<{ searchIssues: Nodes<RawIssue> & { totalCount: number } }>(ISSUE_SEARCH_QUERY, {
        term,
        scope: scopeFilter(scope),
        first,
        ...(after && { after }),
      });
      return {
        nodes: list(data.searchIssues),
        total: data.searchIssues.totalCount,
        next: nextCursor(data.searchIssues),
      };
    },
  );
  // Linear's totalCount isn't known to honour the scope filter, so it stands only while pages remain.
  const items = found.nodes.map(mapIssue);
  return searchResults(items, found.next ? found.total : items.length, found.next != null);
}

function inScope(teams: LinearTeam[], scope: LinearScope): LinearTeam[] {
  return scope.kind === 'team' ? teams.filter((team) => team.id === scope.teamId) : teams;
}

/** One issue without its thread, by identifier (`ENG-123`) or id. */
export async function fetchIssueRef(apiKey: string, id: string): Promise<LinearIssueRef> {
  const request = createLinearRequest(apiKey);
  const data = await request<{ issue: (Omit<LinearIssueRef, 'description'> & { description: string | null }) | null }>(
    ISSUE_REF_QUERY,
    { id },
  );
  if (!data.issue) throw new LinearError('not-found', `${id} doesn't exist in Linear.`);
  return { ...data.issue, description: data.issue.description ?? '' };
}

/** One issue, by identifier (`ENG-123`) or id, with its thread. */
export async function fetchIssue(apiKey: string, id: string): Promise<LinearIssueDetail> {
  const request = createLinearRequest(apiKey);
  const data = await request<{
    viewer: RawUser;
    issue:
      | (RawIssue & {
          description?: string | null;
          labels: Nodes<{ id: string; name: string; color: string }>;
          comments: Nodes<RawComment>;
          team: { id: string; key: string; name: string; states: Nodes<RawState> };
        })
      | null;
  }>(ISSUE_DETAIL_QUERY, { id });

  if (!data.issue) throw new LinearError('not-found', `${id} doesn't exist in Linear.`);

  return {
    ...mapIssue(data.issue),
    description: data.issue.description ?? '',
    labels: list(data.issue.labels),
    comments: list(data.issue.comments).map(mapComment),
    workflowStates: list(data.issue.team.states)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map(mapState),
    viewer: mapUser(data.viewer),
  };
}

// ── Writes ───────────────────────────────────────────────────────────

export async function createComment(apiKey: string, issueId: string, body: string): Promise<void> {
  const request = createLinearRequest(apiKey);
  const data = await request<{ commentCreate: { success: boolean } }>(
    CREATE_COMMENT_MUTATION,
    { issueId, body },
    { idempotent: false },
  );
  if (!data.commentCreate.success) throw new LinearError('unknown', 'Linear rejected the comment.');
}

/** The one Linear write outside comments, and the only thing needing a Write key. */
export async function setIssueState(apiKey: string, id: string, stateId: string): Promise<void> {
  const request = createLinearRequest(apiKey);
  const data = await request<{ issueUpdate: { success: boolean } }>(SET_STATE_MUTATION, { id, stateId });
  if (!data.issueUpdate.success) throw new LinearError('unknown', 'Linear rejected the status change.');
}

// ── Mapping ──────────────────────────────────────────────────────────

function mapIssue(raw: RawIssue): LinearIssueSummary {
  return {
    id: raw.id,
    identifier: raw.identifier,
    title: raw.title,
    url: raw.url,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    priority: raw.priority,
    priorityLabel: raw.priorityLabel,
    state: mapState(raw.state),
    team: raw.team,
    branchName: raw.branchName,
    ...(raw.assignee ? { assignee: mapUser(raw.assignee) } : {}),
    ...(raw.creator ? { creator: mapUser(raw.creator) } : {}),
    ...(raw.estimate != null ? { estimate: raw.estimate } : {}),
    ...(raw.cycle
      ? { cycle: { id: raw.cycle.id, number: raw.cycle.number, ...(raw.cycle.name ? { name: raw.cycle.name } : {}) } }
      : {}),
  };
}

function mapState(raw: RawState): LinearWorkflowState {
  return {
    id: raw.id,
    name: raw.name,
    type: raw.type as LinearWorkflowState['type'],
    color: raw.color,
  };
}

function mapUser(raw: RawUser): LinearUser {
  return {
    id: raw.id,
    name: raw.name,
    displayName: raw.displayName,
    ...(raw.avatarUrl ? { avatarUrl: raw.avatarUrl } : {}),
  };
}

/** Linear comments render as the timeline entries GitHub's comments already do. */
function mapComment(raw: RawComment): TimelineItem {
  return {
    id: raw.id,
    kind: 'comment',
    author: raw.user?.displayName ?? raw.user?.name ?? 'Unknown',
    ...(raw.user?.avatarUrl ? { authorAvatarUrl: raw.user.avatarUrl } : {}),
    body: raw.body,
    createdAt: raw.createdAt,
    url: raw.url,
  };
}
