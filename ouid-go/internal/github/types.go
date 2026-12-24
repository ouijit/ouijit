package github

type Label struct {
	Name  string `json:"name"`
	Color string `json:"color"`
}

type PullRequestSummary struct {
	Number          int     `json:"number"`
	Title           string  `json:"title"`
	State           string  `json:"state"`
	IsDraft         bool    `json:"isDraft"`
	Author          string  `json:"author"`
	AuthorAvatarURL *string `json:"authorAvatarUrl,omitempty"`
	HeadRefName     string  `json:"headRefName"`
	BaseRefName     string  `json:"baseRefName"`
	FromFork        bool    `json:"fromFork"`
	CreatedAt       string  `json:"createdAt"`
	UpdatedAt       string  `json:"updatedAt"`
	URL             string  `json:"url"`
	Additions       int     `json:"additions"`
	Deletions       int     `json:"deletions"`
	ChangedFiles    int     `json:"changedFiles"`
	CommentCount    int     `json:"commentCount"`
	ReviewDecision  *string `json:"reviewDecision"`
	ChecksState     string  `json:"checksState"`
	Labels          []Label `json:"labels"`
	IsMine          bool    `json:"isMine"`
	ReviewRequested bool    `json:"reviewRequested"`
	InMergeQueue    bool    `json:"inMergeQueue"`
}

type ReviewComment struct {
	ID              string  `json:"id"`
	DatabaseID      *int    `json:"databaseId"`
	ViewerCanDelete bool    `json:"viewerCanDelete"`
	Author          string  `json:"author"`
	AuthorAvatarURL *string `json:"authorAvatarUrl,omitempty"`
	Body            string  `json:"body"`
	CreatedAt       string  `json:"createdAt"`
	URL             string  `json:"url"`
	Line            *int    `json:"line"`
	OriginalLine    *int    `json:"originalLine"`
	Side            string  `json:"side"`
}

type ReviewThread struct {
	ID           string          `json:"id"`
	Path         string          `json:"path"`
	Line         *int            `json:"line"`
	OriginalLine *int            `json:"originalLine"`
	Side         string          `json:"side"`
	IsResolved   bool            `json:"isResolved"`
	IsOutdated   bool            `json:"isOutdated"`
	Comments     []ReviewComment `json:"comments"`
}

type CheckRun struct {
	Name       string  `json:"name"`
	Conclusion *string `json:"conclusion"`
	Status     *string `json:"status"`
	URL        *string `json:"url,omitempty"`
}

type MergeQueueStatus struct {
	Stage      string  `json:"stage"`
	EntryState *string `json:"entryState"`
}

type MergeStatus struct {
	Mergeable   string            `json:"mergeable"`
	StateStatus string            `json:"stateStatus"`
	Blockers    []string          `json:"blockers"`
	HardBlock   *string           `json:"hardBlock"`
	CanBypass   bool              `json:"canBypass"`
	Queue       *MergeQueueStatus `json:"queue"`
}

type PullRequestDetail struct {
	PullRequestSummary
	Body            string           `json:"body"`
	BaseSha         string           `json:"baseSha"`
	HeadSha         string           `json:"headSha"`
	ViewerCanUpdate bool             `json:"viewerCanUpdate"`
	Viewer          string           `json:"viewer"`
	ViewerAvatarURL *string          `json:"viewerAvatarUrl,omitempty"`
	Merge           MergeStatus      `json:"merge"`
	Threads         []ReviewThread   `json:"threads"`
	Timeline        []map[string]any `json:"timeline"`
	Checks          []CheckRun       `json:"checks"`
}

type PullRequestFreshness struct {
	HeadSha         string  `json:"headSha"`
	UpdatedAt       string  `json:"updatedAt"`
	State           string  `json:"state"`
	IsDraft         bool    `json:"isDraft"`
	QueueEntryState *string `json:"queueEntryState"`
}

type PullRequestFile struct {
	Path      string `json:"path"`
	Status    string `json:"status"`
	OldPath   string `json:"oldPath,omitempty"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
}

type IssueRow struct {
	Number          int     `json:"number"`
	Title           string  `json:"title"`
	State           string  `json:"state"`
	StateReason     *string `json:"stateReason"`
	Author          string  `json:"author"`
	AuthorAvatarURL *string `json:"authorAvatarUrl,omitempty"`
	CreatedAt       string  `json:"createdAt"`
	UpdatedAt       string  `json:"updatedAt"`
	URL             string  `json:"url"`
}

type IssueDetail struct {
	IssueRow
	Body            string           `json:"body"`
	Labels          []Label          `json:"labels"`
	Assignees       []string         `json:"assignees"`
	CommentCount    int              `json:"commentCount"`
	Timeline        []map[string]any `json:"timeline"`
	Viewer          string           `json:"viewer"`
	ViewerAvatarURL *string          `json:"viewerAvatarUrl,omitempty"`
}

type Inbox struct {
	Viewer          string               `json:"viewer"`
	ViewerAvatarURL *string              `json:"viewerAvatarUrl,omitempty"`
	NeedsReview     []PullRequestSummary `json:"needsReview"`
	Mine            []PullRequestSummary `json:"mine"`
	Others          []PullRequestSummary `json:"others"`
	Next            *string              `json:"next"`
	Total           int                  `json:"total"`
	Trunk           string               `json:"trunk,omitempty"`
	DraftCounts     map[int]int          `json:"draftCounts"`
	LinkedTasks     map[int]int          `json:"linkedTasks"`
}

type IssueList struct {
	Assigned     []IssueRow `json:"assigned"`
	Open         []IssueRow `json:"open"`
	AssignedNext *string    `json:"assignedNext"`
	OpenNext     *string    `json:"openNext"`
}

type RepoSummary struct {
	Identity    Identity `json:"identity"`
	Description *string  `json:"description"`
	IsPrivate   bool     `json:"isPrivate"`
}

// What gh answers, in exactly the fields the documents ask for.

type rawActor struct {
	Login     string  `json:"login"`
	AvatarURL *string `json:"avatarUrl"`
}

type rawLabels struct {
	Nodes []*Label `json:"nodes"`
}

type rawPageInfo struct {
	HasNextPage bool    `json:"hasNextPage"`
	EndCursor   *string `json:"endCursor"`
}

type rawSummary struct {
	Number            int                       `json:"number"`
	Title             string                    `json:"title"`
	State             string                    `json:"state"`
	IsDraft           bool                      `json:"isDraft"`
	URL               string                    `json:"url"`
	CreatedAt         string                    `json:"createdAt"`
	UpdatedAt         string                    `json:"updatedAt"`
	Additions         int                       `json:"additions"`
	Deletions         int                       `json:"deletions"`
	ChangedFiles      int                       `json:"changedFiles"`
	ReviewDecision    *string                   `json:"reviewDecision"`
	HeadRefName       string                    `json:"headRefName"`
	BaseRefName       string                    `json:"baseRefName"`
	IsCrossRepository *bool                     `json:"isCrossRepository"`
	IsInMergeQueue    *bool                     `json:"isInMergeQueue"`
	Author            *rawActor                 `json:"author"`
	Comments          *struct{ TotalCount int } `json:"comments"`
	Labels            *rawLabels                `json:"labels"`
	Commits           *struct {
		Nodes []*struct {
			Commit struct {
				StatusCheckRollup *struct {
					State    string `json:"state"`
					Contexts *struct {
						Nodes []*rawCheckContext `json:"nodes"`
					} `json:"contexts"`
				} `json:"statusCheckRollup"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
}

type rawCheckContext struct {
	Typename   string  `json:"__typename"`
	Name       *string `json:"name"`
	Conclusion *string `json:"conclusion"`
	Status     *string `json:"status"`
	DetailsURL *string `json:"detailsUrl"`
	Context    *string `json:"context"`
	State      *string `json:"state"`
	TargetURL  *string `json:"targetUrl"`
}

type rawReviewComment struct {
	ID              string    `json:"id"`
	DatabaseID      *int      `json:"databaseId"`
	ViewerCanDelete bool      `json:"viewerCanDelete"`
	Body            string    `json:"body"`
	CreatedAt       string    `json:"createdAt"`
	URL             string    `json:"url"`
	Line            *int      `json:"line"`
	OriginalLine    *int      `json:"originalLine"`
	Author          *rawActor `json:"author"`
}

type rawThread struct {
	ID           string `json:"id"`
	IsResolved   bool   `json:"isResolved"`
	IsOutdated   bool   `json:"isOutdated"`
	Path         string `json:"path"`
	Line         *int   `json:"line"`
	OriginalLine *int   `json:"originalLine"`
	DiffSide     string `json:"diffSide"`
	Comments     *struct {
		Nodes []*rawReviewComment `json:"nodes"`
	} `json:"comments"`
}

type rawTimelineNode struct {
	Typename        string    `json:"__typename"`
	ID              string    `json:"id"`
	DatabaseID      *int      `json:"databaseId"`
	ViewerCanDelete *bool     `json:"viewerCanDelete"`
	Body            *string   `json:"body"`
	State           *string   `json:"state"`
	CreatedAt       string    `json:"createdAt"`
	URL             *string   `json:"url"`
	Author          *rawActor `json:"author"`
	Actor           *rawActor `json:"actor"`
	Reason          *string   `json:"reason"`
}

type rawTimeline struct {
	Nodes []*rawTimelineNode `json:"nodes"`
}

type rawIssue struct {
	Number      int                       `json:"number"`
	Title       string                    `json:"title"`
	Body        *string                   `json:"body"`
	State       string                    `json:"state"`
	StateReason *string                   `json:"stateReason"`
	URL         string                    `json:"url"`
	CreatedAt   string                    `json:"createdAt"`
	UpdatedAt   string                    `json:"updatedAt"`
	Author      *rawActor                 `json:"author"`
	Comments    *struct{ TotalCount int } `json:"comments"`
	Labels      *rawLabels                `json:"labels"`
	Assignees   *struct {
		Nodes []*struct {
			Login string `json:"login"`
		} `json:"nodes"`
	} `json:"assignees"`
	Timeline *rawTimeline `json:"timelineItems"`
}

type rawDetail struct {
	rawSummary
	Body                  *string `json:"body"`
	HeadRefOid            string  `json:"headRefOid"`
	BaseRefOid            string  `json:"baseRefOid"`
	Mergeable             string  `json:"mergeable"`
	MergeStateStatus      string  `json:"mergeStateStatus"`
	ViewerCanUpdate       bool    `json:"viewerCanUpdate"`
	ViewerCanMergeAsAdmin bool    `json:"viewerCanMergeAsAdmin"`
	IsMergeQueueEnabled   *bool   `json:"isMergeQueueEnabled"`
	MergeQueueEntry       *struct {
		State string `json:"state"`
	} `json:"mergeQueueEntry"`
	AutoMergeRequest *struct{} `json:"autoMergeRequest"`
	ReviewThreads    *struct {
		Nodes []*rawThread `json:"nodes"`
	} `json:"reviewThreads"`
	Timeline *rawTimeline `json:"timelineItems"`
}
