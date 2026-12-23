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

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/parser"
	gmtext "github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"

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

// spacedLocalImage: CommonMark ends a link destination at its first space, so
// an absolute path with one in it needs a parser of its own, as the window's has.
type spacedLocalImage struct{}

var spacedImage = regexp.MustCompile(`^!\[[^\]\n]*\]\((/[^()<>"\n]* [^()<>"\n]*?)(?: +"[^"\n]*")? *\)`)

func (spacedLocalImage) Trigger() []byte { return []byte{'!'} }

func (spacedLocalImage) Parse(_ ast.Node, block gmtext.Reader, _ parser.Context) ast.Node {
	line, _ := block.PeekLine()
	m := spacedImage.FindSubmatchIndex(line)
	if m == nil {
		return nil
	}
	link := ast.NewLink()
	link.Destination = append([]byte(nil), line[m[2]:m[3]]...)
	block.Advance(m[1])
	return ast.NewImage(link)
}

var markdown = goldmark.New(goldmark.WithExtensions(extension.GFM), goldmark.WithParserOptions(
	parser.WithInlineParsers(util.Prioritized(spacedLocalImage{}, 100)),
))

// localImagePaths is every absolute path a reply shows as an image, as written.
func localImagePaths(text string) []string {
	source := []byte(text)
	var found []string
	seen := map[string]bool{}
	_ = ast.Walk(markdown.Parser().Parse(gmtext.NewReader(source)), func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if image, ok := n.(*ast.Image); ok && entering {
			href := string(image.Destination)
			if !seen[href] && localImageFile(href) != "" {
				seen[href] = true
				found = append(found, href)
			}
		}
		return ast.WalkContinue, nil
	})
	return found
}
