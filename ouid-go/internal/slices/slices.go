// Package slices links every slice of ouid into the binary; each registers its
// handlers and routes in init.
package slices

import (
	_ "github.com/ouijit/ouijit/ouid-go/internal/analysis"
	_ "github.com/ouijit/ouijit/ouid-go/internal/automations"
	_ "github.com/ouijit/ouijit/ouid-go/internal/board"
	_ "github.com/ouijit/ouijit/ouid-go/internal/chats"
	_ "github.com/ouijit/ouijit/ouid-go/internal/cliapi"
	_ "github.com/ouijit/ouijit/ouid-go/internal/difflens"
	_ "github.com/ouijit/ouijit/ouid-go/internal/diffnotes"
	_ "github.com/ouijit/ouijit/ouid-go/internal/files"
	_ "github.com/ouijit/ouijit/ouid-go/internal/follows"
	_ "github.com/ouijit/ouijit/ouid-go/internal/github"
	_ "github.com/ouijit/ouijit/ouid-go/internal/gitops"
	_ "github.com/ouijit/ouijit/ouid-go/internal/health"
	_ "github.com/ouijit/ouijit/ouid-go/internal/linear"
	_ "github.com/ouijit/ouijit/ouid-go/internal/machines"
	_ "github.com/ouijit/ouijit/ouid-go/internal/orchestration"
	_ "github.com/ouijit/ouijit/ouid-go/internal/owner"
	_ "github.com/ouijit/ouijit/ouid-go/internal/projects"
	_ "github.com/ouijit/ouijit/ouid-go/internal/terminals"
	_ "github.com/ouijit/ouijit/ouid-go/internal/window"
)
