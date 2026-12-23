package github

import (
	"fmt"
	"strings"
)

// Every document takes its arguments as declared variables, so a branch or
// repo name with a quote in it cannot break it; only state enums, from fixed
// lists, are written in. A server without merge queues (GHES before 3.12)
// rejects any document naming their fields, so those documents are built per server.

func ifQueue(mergeQueue bool, s string) string {
	if mergeQueue {
		return s
	}
	return ""
}

func prSummaryFields(mergeQueue bool) string {
	return `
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
  ` + ifQueue(mergeQueue, "isInMergeQueue") + `
  author { login avatarUrl }
  comments { totalCount }
  labels(first: 10) { nodes { name color } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
`
}

func pullRequestListQuery(mergeQueue bool, states []string) string {
	return `
query($owner: String!, $repo: String!, $first: Int!, $after: String, $reviewQuery: String!, $firstPage: Boolean!) {
  viewer @include(if: $firstPage) { login avatarUrl }
  repository(owner: $owner, name: $repo) {
    defaultBranchRef @include(if: $firstPage) { name }
    pullRequests(first: $first, after: $after, states: [` + strings.Join(states, ",") + `], orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      nodes { ` + prSummaryFields(mergeQueue) + ` }
      pageInfo { hasNextPage endCursor }
    }
  }
  reviewRequested: search(query: $reviewQuery, type: ISSUE, first: 100) @include(if: $firstPage) {
    nodes { ... on PullRequest { number } }
  }
}`
}

func pullRequestDetailQuery(mergeQueue bool) string {
	return `
query($owner: String!, $repo: String!, $number: Int!) {
  viewer { login avatarUrl }
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      ` + prSummaryFields(mergeQueue) + `
      body
      headRefOid
      baseRefOid
      mergeable
      mergeStateStatus
      viewerCanUpdate
      viewerCanMergeAsAdmin
      ` + ifQueue(mergeQueue, "isMergeQueueEnabled mergeQueueEntry { state } autoMergeRequest { enabledAt }") + `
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
          ` + ifQueue(mergeQueue, "ADDED_TO_MERGE_QUEUE_EVENT REMOVED_FROM_MERGE_QUEUE_EVENT") + `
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
          ` + ifQueue(mergeQueue, `... on AddedToMergeQueueEvent { id createdAt actor { login avatarUrl } }
          ... on RemovedFromMergeQueueEvent { id createdAt reason actor { login avatarUrl } }`) + `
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
}`
}

const listIssueFields = `
  number
  title
  state
  stateReason
  url
  createdAt
  updatedAt
  author { login avatarUrl }
`

const issueFields = `
  ` + listIssueFields + `
  body
  comments { totalCount }
  labels(first: 10) { nodes { name color } }
  assignees(first: 10) { nodes { login } }
`

const issueListQuery = `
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
      nodes { ` + listIssueFields + ` }
      pageInfo { hasNextPage endCursor }
    }
  }
  assigned: search(query: $assigned, type: ISSUE, first: $first, after: $assignedAfter) @include(if: $withAssigned) {
    nodes { ... on Issue { ` + listIssueFields + ` } }
    pageInfo { hasNextPage endCursor }
  }
}`

func pullRequestSearchQuery(mergeQueue bool) string {
	return `
query($search: String!, $first: Int!) {
  viewer { login avatarUrl }
  search(query: $search, type: ISSUE, first: $first) {
    nodes { ... on PullRequest { ` + prSummaryFields(mergeQueue) + ` } }
  }
}`
}

func pullRequestByNumberQuery(mergeQueue bool) string {
	return `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) { ` + prSummaryFields(mergeQueue) + ` }
  }
}`
}

// pullRequestsByNumberOrBranchQuery asks by number, head and base in one round
// trip, an alias each. issueOrPullRequest answers an issue's number with an
// empty object where pullRequest would fail the whole document.
func pullRequestsByNumberOrBranchQuery(mergeQueue bool, numbers, heads, bases int) string {
	fields := prSummaryFields(mergeQueue)
	var declared, lookups []string
	for i := 0; i < numbers; i++ {
		declared = append(declared, fmt.Sprintf("$n%d: Int!", i))
		lookups = append(lookups, fmt.Sprintf("n%d: issueOrPullRequest(number: $n%d) { ... on PullRequest { %s } }", i, i, fields))
	}
	for i := 0; i < heads; i++ {
		declared = append(declared, fmt.Sprintf("$h%d: String!", i))
		lookups = append(lookups, fmt.Sprintf("h%d: pullRequests(headRefName: $h%d, states: [OPEN, MERGED], first: 5, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { %s } }", i, i, fields))
	}
	for i := 0; i < bases; i++ {
		declared = append(declared, fmt.Sprintf("$b%d: String!", i))
		lookups = append(lookups, fmt.Sprintf("b%d: pullRequests(baseRefName: $b%d, states: [OPEN], first: 10) { nodes { %s } }", i, i, fields))
	}
	decl := ""
	for _, d := range declared {
		decl += ", " + d
	}
	return `
query($owner: String!, $repo: String!` + decl + `) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    defaultBranchRef { name }
    ` + strings.Join(lookups, "\n    ") + `
  }
}`
}

const issueSearchQuery = `
query($search: String!, $first: Int!) {
  search(query: $search, type: ISSUE, first: $first) {
    nodes { ... on Issue { ` + listIssueFields + ` } }
  }
}`

func issueListByStateQuery(states []string) string {
	return `
query($owner: String!, $repo: String!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    issues(first: $first, after: $after, states: [` + strings.Join(states, ",") + `], orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      nodes { ` + listIssueFields + ` }
      pageInfo { hasNextPage endCursor }
    }
  }
}`
}

const issueByNumberQuery = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) { ` + listIssueFields + ` }
  }
}`

const issueDetailQuery = `
query($owner: String!, $repo: String!, $number: Int!) {
  viewer { login avatarUrl }
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      ` + issueFields + `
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
}`

const resolveThreadMutation = `
mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) {
    thread { id isResolved }
  }
}`

const unresolveThreadMutation = `
mutation($threadId: ID!) {
  unresolveReviewThread(input: { threadId: $threadId }) {
    thread { id isResolved }
  }
}`

func pullRequestFreshnessQuery(mergeQueue bool) string {
	return `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      headRefOid
      updatedAt
      state
      isDraft
      ` + ifQueue(mergeQueue, "mergeQueueEntry { state }") + `
    }
  }
}`
}

const mergeQueuePlaceQuery = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) { id isInMergeQueue autoMergeRequest { enabledAt } }
  }
}`

const dequeuePullRequestMutation = `
mutation($id: ID!) {
  dequeuePullRequest(input: { id: $id }) { clientMutationId }
}`

const disableAutoMergeMutation = `
mutation($id: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId }
}`

const mergeQueueSchemaQuery = `
query {
  pullRequest: __type(name: "PullRequest") { fields { name } }
  timelineItem: __type(name: "PullRequestTimelineItemsItemType") { enumValues { name } }
}`
