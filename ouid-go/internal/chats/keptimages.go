package chats

import (
	"crypto/sha256"
	"encoding/hex"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/files"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

var keptName = regexp.MustCompile(`^[0-9a-f]{64}\.[a-z0-9]+$`)

func keptDir() string { return filepath.Join(paths.UserData(), "chat-images") }

func keep(file string) string {
	if files.ImageMime(file) == "" {
		return ""
	}
	info, err := os.Stat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > files.MaxImageBytes {
		return ""
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(data)
	name := hex.EncodeToString(sum[:]) + strings.ToLower(filepath.Ext(file))
	target := filepath.Join(keptDir(), name)
	if _, err := os.Stat(target); err == nil {
		now := time.Now()
		_ = os.Chtimes(target, now, now)
		return name
	}
	if os.MkdirAll(keptDir(), 0o700) != nil || os.WriteFile(target+".tmp", data, 0o600) != nil || os.Rename(target+".tmp", target) != nil {
		return ""
	}
	return name
}

// keepImages copies each local image a finished reply shows under a name from
// its content, so the reply goes on showing what it showed after the file at
// that path is overwritten.
func keepImages(text string) map[string]any {
	kept := map[string]any{}
	for _, href := range localImagePaths(text) {
		if file := localImageFile(href); file != "" {
			if name := keep(file); name != "" {
				kept[href] = name
			}
		}
	}
	if len(kept) == 0 {
		return nil
	}
	return kept
}

// keptUnsaved: a live chat's replies reach the database a moment after they
// keep a copy, so a copy kept again within the last minute may be shown by one
// the database cannot see yet.
const keptUnsaved = time.Minute

func discardKeptImages(names []string) {
	for _, name := range names {
		if !keptName.MatchString(name) {
			continue
		}
		file := filepath.Join(keptDir(), name)
		if info, err := os.Stat(file); err == nil && time.Since(info.ModTime()) >= keptUnsaved {
			_ = os.Remove(file)
		}
	}
}

func readKeptImage(name string) any {
	if !keptName.MatchString(name) {
		return nil
	}
	return files.ImageDataURL(filepath.Join(keptDir(), name))
}

func readLocalImage(href string) any {
	if file := localImageFile(href); file != "" {
		return files.ImageDataURL(file)
	}
	return nil
}

// localImageFile is the file an image's href names on the chat's machine, or "" for one that is not a local file.
func localImageFile(href string) string {
	if strings.HasPrefix(href, "file://") {
		u, err := url.Parse(href)
		if err != nil {
			return ""
		}
		return u.Path
	}
	if strings.HasPrefix(href, "/") && !strings.HasPrefix(href, "//") {
		if cut := strings.IndexAny(href, "?#"); cut >= 0 {
			href = href[:cut]
		}
		if decoded, err := url.PathUnescape(href); err == nil {
			return decoded
		}
		return href
	}
	return ""
}

var (
	codeFence  = regexp.MustCompile("(?ms)^ {0,3}(```|~~~).*?^ {0,3}(```|~~~)[^\n]*$")
	codeSpan   = regexp.MustCompile("`[^`\n]+`")
	imageLinks = []*regexp.Regexp{
		// CommonMark ends a link destination at its first space, so an absolute path with one in it needs its own.
		regexp.MustCompile(`!\[[^\]\n]*\]\((/[^()<>"\n]* [^()<>"\n]*?)(?: +"[^"\n]*")? *\)`),
		regexp.MustCompile(`!\[[^\]\n]*\]\(\s*<([^>\n]+)>(?:\s+"[^"\n]*")?\s*\)`),
		regexp.MustCompile(`!\[[^\]\n]*\]\(\s*([^\s()<>]+)(?:\s+"[^"\n]*")?\s*\)`),
	}
)

// localImagePaths is every absolute path a reply shows as an image, as written, outside code.
func localImagePaths(markdown string) []string {
	text := codeSpan.ReplaceAllString(codeFence.ReplaceAllString(markdown, ""), "")
	var found []string
	seen := map[string]bool{}
	for _, link := range imageLinks {
		for _, match := range link.FindAllStringSubmatch(text, -1) {
			href := match[1]
			if !seen[href] && localImageFile(href) != "" {
				seen[href] = true
				found = append(found, href)
			}
		}
		text = link.ReplaceAllString(text, "")
	}
	return found
}
