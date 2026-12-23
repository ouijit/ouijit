package board

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

var attachmentRef = regexp.MustCompile(`!\[\]\(([^)]+)\)`)

func attachmentsDir() string { return filepath.Join(paths.UserData(), "attachments") }

func attachmentPaths(text string) []string {
	seen := map[string]bool{}
	var out []string
	decode := strings.NewReplacer("%29", ")", "%28", "(")
	for _, m := range attachmentRef.FindAllStringSubmatch(text, -1) {
		p := strings.ReplaceAll(decode.Replace(m[1]), "%25", "%")
		if !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	return out
}

// cleanupAttachments deletes those of candidates no description in the
// project still names, trashed tasks' included: a chip can be pasted from one
// task to another.
func cleanupAttachments(project string, candidates []string) {
	if len(candidates) == 0 {
		return
	}
	referenced := map[string]bool{}
	rows, err := store.DB().Query(`SELECT prompt FROM tasks WHERE project_path = ? AND prompt IS NOT NULL`, project)
	if err != nil {
		return
	}
	for rows.Next() {
		var prompt string
		if rows.Scan(&prompt) == nil {
			for _, p := range attachmentPaths(prompt) {
				referenced[p] = true
			}
		}
	}
	rows.Close()
	dir := attachmentsDir() + string(filepath.Separator)
	for _, p := range candidates {
		abs, _ := filepath.Abs(p)
		if referenced[p] || !strings.HasPrefix(abs, dir) {
			continue
		}
		if err := os.Remove(p); err == nil {
			log.Info("deleted orphan attachment", "filePath", p)
		}
	}
}

func setDescription(project string, n int, description string) Result {
	previous := GetTask(project, n)
	result := setField(project, n, "prompt", nullable(description))
	if !result.Success || previous == nil {
		return result
	}
	kept := map[string]bool{}
	for _, p := range attachmentPaths(description) {
		kept[p] = true
	}
	var removed []string
	for _, p := range attachmentPaths(previous.Prompt) {
		if !kept[p] {
			removed = append(removed, p)
		}
	}
	cleanupAttachments(project, removed)
	return result
}
