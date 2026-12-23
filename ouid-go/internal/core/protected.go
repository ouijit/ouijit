package core

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// ProtectedRoots are where macOS asks the user before an app reads inside, so
// ouid only goes there for something the user did there.
func ProtectedRoots() []string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	home, _ := os.UserHomeDir()
	var roots []string
	for _, dir := range []string{"Desktop", "Documents", "Downloads", "Library/Mobile Documents", "Library/CloudStorage"} {
		roots = append(roots, filepath.Join(home, dir))
	}
	return append(roots, "/Volumes")
}

// ProtectedRootOf is the protected root target is in, or "".
func ProtectedRootOf(target string) string {
	resolved, err := filepath.Abs(target)
	if err != nil {
		return ""
	}
	for _, root := range ProtectedRoots() {
		if resolved == root || strings.HasPrefix(resolved, root+string(filepath.Separator)) {
			return root
		}
	}
	return ""
}

func IsProtected(target string) bool { return ProtectedRootOf(target) != "" }

// ProtectedLast moves a PATH's protected directories last, so a lookup that
// finds its binary elsewhere never reaches them.
func ProtectedLast(pathValue string) string {
	var open, guarded []string
	for _, dir := range strings.Split(pathValue, string(filepath.ListSeparator)) {
		if IsProtected(dir) {
			guarded = append(guarded, dir)
		} else {
			open = append(open, dir)
		}
	}
	return strings.Join(append(open, guarded...), string(filepath.ListSeparator))
}

func WithoutProtected(pathValue string) string {
	var open []string
	for _, dir := range strings.Split(pathValue, string(filepath.ListSeparator)) {
		if !IsProtected(dir) {
			open = append(open, dir)
		}
	}
	return strings.Join(open, string(filepath.ListSeparator))
}
