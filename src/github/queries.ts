/**
 * GraphQL documents. Every one takes its arguments as declared variables, so a
 * branch or repo name containing a quote cannot break the document. Only state
 * enums, from fixed lists, are written in, as `ghGraphql` sends only scalar variables.
 */

/**
 * A server without merge queues (GHES before 3.12) rejects any document that
 * names their fields or timeline events, so the documents that would are built
 * per server. See `hasMergeQueue`.
 */

/** Fields every PR row in the inbox needs. */
const prSummaryFields = (mergeQueue: boolean) => `
  number
  title
  state
  isDraft
  url
  createdAt
  updatedAt
  additions
  deletions
  changedFiles
  reviewDecision
  headRefName
  baseRefName
  isCrossRepository
  ${mergeQueue ? 'isInMergeQueue' : ''}
  author { login avatarUrl }
  comments { totalCount }
  labels(first: 10) { nodes { name color } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
`;

/**
 * The inbox, a page at a time. The `reviewRequested` search runs alongside the
 * first page of the plain list because a review request can land on a team: `reviewRequests` on
 * the PR names the team without saying whether the viewer is in it.
 */
export const pullRequestListQuery = (mergeQueue: boolean, states: readonly string[] = ['OPEN']) => `
query($owner: String!, $repo: String!, $first: Int!, $after: String, $reviewQuery: String!, $firstPage: Boolean!) {
  viewer @include(if: $firstPage) { login avatarUrl }
  repository(owner: $owner, name: $repo) {
    defaultBranchRef @include(if: $firstPage) { name }
    pullRequests(first: $first, after: $after, states: [${states}], orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      nodes { ${prSummaryFields(mergeQueue)} }
      pageInfo { hasNextPage endCursor }
    }
  }
  reviewRequested: search(query: $reviewQuery, type: ISSUE, first: 100) @include(if: $firstPage) {
    nodes { ... on PullRequest { number } }
  }
}`;

/**
 * Everything the PR detail view renders, in one document: each `gh` call is a
 * fork, and the rate limit is shared with every other tool using the token.
 */
export const pullRequestDetailQuery = (mergeQueue: boolean) => `
query($owner: String!, $repo: String!, $number: Int!) {
  viewer { login avatarUrl }
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      ${prSummaryFields(mergeQueue)}
      body
      headRefOid
      baseRefOid
      mergeable
      mergeStateStatus
      viewerCanUpdate
      viewerCanMergeAsAdmin
      ${mergeQueue ? 'isMergeQueueEnabled mergeQueueEntry { state } autoMergeRequest { enabledAt }' : ''}
      reviewThreads(first: 100) {
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          diffSide
          # A comment has no side of its own — the side belongs to the thread
          # it hangs off, and PullRequestReviewComment has no diffSide field.
          comments(first: 50) {
            nodes {
              id
              databaseId
              body
              createdAt
              url
              line
              originalLine
              viewerCanDelete
              author { login avatarUrl }
            }
          }
        }
      }
      timelineItems(
        last: 60
        itemTypes: [
          ISSUE_COMMENT
          PULL_REQUEST_REVIEW
          MERGED_EVENT
          CLOSED_EVENT
          REOPENED_EVENT
          READY_FOR_REVIEW_EVENT
          ${mergeQueue ? 'ADDED_TO_MERGE_QUEUE_EVENT REMOVED_FROM_MERGE_QUEUE_EVENT' : ''}
        ]
      ) {
        nodes {
          __typename
          ... on IssueComment { id databaseId body createdAt url viewerCanDelete author { login avatarUrl } }
          ... on PullRequestReview { id body state createdAt url author { login avatarUrl } }
          ... on MergedEvent { id createdAt url actor { login avatarUrl } }
          ... on ClosedEvent { id createdAt actor { login avatarUrl } }
          ... on ReopenedEvent { id createdAt actor { login avatarUrl } }
          ... on ReadyForReviewEvent { id createdAt actor { login avatarUrl } }
          ${
            mergeQueue
              ? `... on AddedToMergeQueueEvent { id createdAt actor { login avatarUrl } }
          ... on RemovedFromMergeQueueEvent { id createdAt reason actor { login avatarUrl } }`
              : ''
          }
        }
      }
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              state
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun { name conclusion status detailsUrl }
                  ... on StatusContext { context state targetUrl }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

/** What a row of the Issues list draws. */
const LIST_ISSUE_FIELDS = `
  number
  title
  state
  stateReason
  url
  createdAt
  updatedAt
  author { login avatarUrl }
`;

/**
 * The open issue, which is the only place the body and the sidebar are read.
 * The list document fetches two pages of up to 50, so carrying these on a row
 * is a hundred issue bodies to draw five fields.
 */
const ISSUE_FIELDS = `
  ${LIST_ISSUE_FIELDS}
  body
  comments { totalCount }
  labels(first: 10) { nodes { name color } }
  assignees(first: 10) { nodes { login } }
`;

/**
 * The repo's open issues and the ones assigned to the viewer, in one document.
 *
 * The assigned half goes through `search` rather than `issues(filterBy:)`:
 * that filter takes a login, which we would have to fetch first, while search
 * understands `assignee:@me` and answers in the same round trip.
 */
export const ISSUE_LIST_QUERY = `
query(
  $owner: String!
  $repo: String!
  $first: Int!
  $assigned: String!
  $withOpen: Boolean!
  $openAfter: String
  $withAssigned: Boolean!
  $assignedAfter: String
) {
  repository(owner: $owner, name: $repo) {
    issues(first: $first, after: $openAfter, states: [OPEN], orderBy: { field: UPDATED_AT, direction: DESC })
      @include(if: $withOpen) {
      nodes { ${LIST_ISSUE_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }
  assigned: search(query: $assigned, type: ISSUE, first: $first, after: $assignedAfter) @include(if: $withAssigned) {
    nodes { ... on Issue { ${LIST_ISSUE_FIELDS} } }
    pageInfo { hasNextPage endCursor }
  }
}`;

/**
 * Pull requests in any state matching what was typed, through GitHub's own
 * search. The variable is not `$query`: `gh api graphql` takes the document
 * itself as `query=`, and refuses a variable of the same name.
 */
export const pullRequestSearchQuery = (mergeQueue: boolean) => `
query($search: String!, $first: Int!) {
  viewer { login avatarUrl }
  search(query: $search, type: ISSUE, first: $first) {
    nodes { ... on PullRequest { ${prSummaryFields(mergeQueue)} } }
  }
}`;

/**
 * A number typed into the search box, looked up as one. Search matches text,
 * so `412` would otherwise find the issues that mention 412 rather than #412.
 */
export const pullRequestByNumberQuery = (mergeQueue: boolean) => `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) { ${prSummaryFields(mergeQueue)} }
  }
}`;

/**
 * Pull requests by number, by head branch and by base branch, however far down the list they sit, in one round
 * trip: one alias per number (`n0`…), head (`h0`…) and base (`b0`…). `issueOrPullRequest` answers an issue's number
 * with an empty object where `pullRequest` would fail the whole document.
 */
export const pullRequestsByNumberOrBranchQuery = (
  mergeQueue: boolean,
  numbers: number,
  heads: number,
  bases: number,
) => {
  const fields = prSummaryFields(mergeQueue);
  const n = Array.from({ length: numbers }, (_, i) => i);
  const h = Array.from({ length: heads }, (_, i) => i);
  const b = Array.from({ length: bases }, (_, i) => i);
  const declared = [
    ...n.map((i) => `$n${i}: Int!`),
    ...h.map((i) => `$h${i}: String!`),
    ...b.map((i) => `$b${i}: String!`),
  ];
  const lookups = [
    ...n.map((i) => `n${i}: issueOrPullRequest(number: $n${i}) { ... on PullRequest { ${fields} } }`),
    ...h.map(
      (i) =>
        `h${i}: pullRequests(headRefName: $h${i}, states: [OPEN, MERGED], first: 5, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${fields} } }`,
    ),
    ...b.map((i) => `b${i}: pullRequests(baseRefName: $b${i}, states: [OPEN], first: 10) { nodes { ${fields} } }`),
  ];
  return `
query($owner: String!, $repo: String!${declared.map((d) => `, ${d}`).join('')}) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    defaultBranchRef { name }
    ${lookups.join('\n    ')}
  }
}`;
};

export const ISSUE_SEARCH_QUERY = `
query($search: String!, $first: Int!) {
  search(query: $search, type: ISSUE, first: $first) {
    nodes { ... on Issue { ${LIST_ISSUE_FIELDS} } }
  }
}`;

export const issueListByStateQuery = (states: readonly string[]) => `
query($owner: String!, $repo: String!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    issues(first: $first, after: $after, states: [${states}], orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      nodes { ${LIST_ISSUE_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export const ISSUE_BY_NUMBER_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) { ${LIST_ISSUE_FIELDS} }
  }
}`;

/**
 * One issue and its thread, fetched by number so a closed issue or one past the
 * list's limit is still readable and convertible to a task.
 */
export const ISSUE_DETAIL_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  viewer { login avatarUrl }
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      ${ISSUE_FIELDS}
      timelineItems(last: 60, itemTypes: [ISSUE_COMMENT, CLOSED_EVENT, REOPENED_EVENT]) {
        nodes {
          __typename
          ... on IssueComment { id databaseId body createdAt url viewerCanDelete author { login avatarUrl } }
          ... on ClosedEvent { id createdAt actor { login avatarUrl } }
          ... on ReopenedEvent { id createdAt actor { login avatarUrl } }
        }
      }
    }
  }
}`;

export const RESOLVE_THREAD_MUTATION = `
mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) {
    thread { id isResolved }
  }
}`;

export const UNRESOLVE_THREAD_MUTATION = `
mutation($threadId: ID!) {
  unresolveReviewThread(input: { threadId: $threadId }) {
    thread { id isResolved }
  }
}`;

/**
 * Whether what is on screen is still current, in a handful of fields.
 * `updatedAt` moves for a comment or review as well as a push, so the pair says
 * both whether anything is new and whether it is code.
 */
export const pullRequestFreshnessQuery = (mergeQueue: boolean) => `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      headRefOid
      updatedAt
      state
      isDraft
      ${mergeQueue ? 'mergeQueueEntry { state }' : ''}
    }
  }
}`;

export const MERGE_QUEUE_PLACE_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) { id isInMergeQueue autoMergeRequest { enabledAt } }
  }
}`;

export const DEQUEUE_PULL_REQUEST_MUTATION = `
mutation($id: ID!) {
  dequeuePullRequest(input: { id: $id }) { clientMutationId }
}`;

export const DISABLE_AUTO_MERGE_MUTATION = `
mutation($id: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId }
}`;

/** Whether this server has merge queues: the fields above, and their timeline events. */
export const MERGE_QUEUE_SCHEMA_QUERY = `
query {
  pullRequest: __type(name: "PullRequest") { fields { name } }
  timelineItem: __type(name: "PullRequestTimelineItemsItemType") { enumValues { name } }
}`;
