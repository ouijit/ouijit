package linear

// Written out rather than built from a model: everything a row or a detail
// needs is selected up front, not resolved a request per relation.

const userFields = `id name displayName avatarUrl`

const stateFields = `id name type color`

const issueFields = `
  id
  identifier
  title
  url
  createdAt
  updatedAt
  priority
  priorityLabel
  estimate
  branchName
  state { ` + stateFields + ` }
  team { id key name }
  assignee { ` + userFields + ` }
  creator { ` + userFields + ` }
  cycle { id number name }
`

// The teams the key can see, and the children of the workspace label group
// named repo, which other Linear integrations name owner/repo.
const scopeOptionsQuery = `
query {
  teams(first: 100) {
    nodes { id key name triageEnabled }
  }
  issueLabels(first: 250, filter: { parent: { name: { eq: "repo" } } }) {
    nodes { id name }
  }
}`

var groupFilters = map[string]string{
	"triage":     `{ state: { type: { eq: "triage" } } }`,
	"started":    `{ assignee: { isMe: { eq: true } } }, { state: { type: { eq: "started" } } }`,
	"assigned":   `{ assignee: { isMe: { eq: true } } }, { state: { type: { in: ["backlog", "unstarted"] } } }`,
	"cycle":      `{ cycle: { isActive: { eq: true } } }, { state: { type: { in: ["backlog", "unstarted", "started"] } } }`,
	"incomplete": `{ state: { type: { in: ["backlog", "unstarted", "started"] } } }`,
}

// Ordered by sort rather than orderBy, whose direction is Linear's to choose.
func groupConnection(group, after string) string {
	return `issues(
    first: $first
    ` + after + `
    sort: [{ updatedAt: { order: Descending } }]
    filter: { and: [$scope, ` + groupFilters[group] + `] }
  ) { nodes { ` + issueFields + ` } pageInfo { hasNextPage endCursor } }`
}

var issueGroupsQuery = `
query($scope: IssueFilter!, $first: Int!) {
  triage: ` + groupConnection("triage", "") + `
  started: ` + groupConnection("started", "") + `
  assigned: ` + groupConnection("assigned", "") + `
  cycle: ` + groupConnection("cycle", "") + `
}`

func issueGroupQuery(group string) string {
	return `
query($scope: IssueFilter!, $first: Int!, $after: String) {
  issues: ` + groupConnection(group, "after: $after") + `
}`
}

const issueSearchQuery = `
query($term: String!, $scope: IssueFilter!, $first: Int!) {
  searchIssues(term: $term, filter: $scope, first: $first) { nodes { ` + issueFields + ` } }
}`

const issueDetailQuery = `
query($id: String!) {
  viewer { ` + userFields + ` }
  issue(id: $id) {
    ` + issueFields + `
    description
    labels(first: 20) { nodes { id name color } }
    comments(first: 60) {
      nodes { id body createdAt url user { ` + userFields + ` } }
    }
    team {
      id
      key
      name
      states(first: 50) { nodes { ` + stateFields + ` position } }
    }
  }
}`

const issueRefQuery = `
query($id: String!) {
  issue(id: $id) { id identifier title description url branchName }
}`

const createCommentMutation = `
mutation($issueId: String!, $body: String!) {
  commentCreate(input: { issueId: $issueId, body: $body }) {
    success
  }
}`

const setStateMutation = `
mutation($id: String!, $stateId: String!) {
  issueUpdate(id: $id, input: { stateId: $stateId }) {
    success
  }
}`
