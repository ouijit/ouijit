package files

import (
	"encoding/base64"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

const (
	maxAttachmentBytes = 25 * 1024 * 1024
	maxImageBytes      = 12 * 1024 * 1024
)

var imageMimes = map[string]string{
	"apng": "image/apng", "avif": "image/avif", "bmp": "image/bmp", "gif": "image/gif",
	"heic": "image/heic", "ico": "image/x-icon", "jpeg": "image/jpeg", "jpg": "image/jpeg",
	"png": "image/png", "svg": "image/svg+xml", "tif": "image/tiff", "tiff": "image/tiff",
	"webp": "image/webp",
}

func init() {
	ipc.Handle("task:save-attachment", func(a ipc.Args) (any, error) { return saveAttachment(a.Bytes(0), a.String(1)), nil })
	// A path outside the store was handed to the app, and opening it here would ask macOS on ouid's behalf.
	ipc.Handle("chat:attachment-preview", func(a ipc.Args) (any, error) {
		file := a.String(0)
		if !isStoredAttachment(file) {
			return nil, nil
		}
		return imageDataURL(file), nil
	})
	ipc.Handle("chat:attachment-size", func(a ipc.Args) (any, error) {
		file := a.String(0)
		if !isStoredAttachment(file) {
			return nil, nil
		}
		info, err := os.Stat(file)
		if err != nil || !info.Mode().IsRegular() {
			return nil, nil
		}
		return info.Size(), nil
	})
}

func attachmentsDir() string { return filepath.Join(paths.UserData(), "attachments") }

func isStoredAttachment(file string) bool {
	resolved, err := filepath.Abs(file)
	return err == nil && filepath.Dir(resolved) == attachmentsDir()
}

// imageDataURL is nil for a file that is not an image, not there, or too big to show.
func imageDataURL(file string) any {
	mime := imageMime(file)
	if mime == "" {
		return nil
	}
	info, err := os.Stat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxImageBytes {
		return nil
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(b)
}

func imageMime(file string) string {
	cut := strings.LastIndexByte(file, '.')
	if cut < 0 {
		return ""
	}
	return imageMimes[strings.ToLower(file[cut+1:])]
}

type saveResult struct {
	Success bool   `json:"success"`
	Path    string `json:"path,omitempty"`
	Error   string `json:"error,omitempty"`
}

func saveAttachment(data []byte, name string) saveResult {
	if len(data) == 0 {
		return saveResult{Error: "Attachment is empty"}
	}
	if len(data) > maxAttachmentBytes {
		return saveResult{Error: "Attachment exceeds the 25 MB limit"}
	}
	dir := attachmentsDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return saveResult{Error: err.Error()}
	}
	base := strings.TrimLeft(filepath.Base(strings.ReplaceAll(name, `\`, "/")), ".")
	if base == "" || base == "/" {
		base = "attachment"
	}
	file := filepath.Join(dir, generateID("att")+"-"+base)
	if err := os.WriteFile(file, data, 0o644); err != nil {
		return saveResult{Error: err.Error()}
	}
	return saveResult{Success: true, Path: file}
}

// generateID is `<prefix>-<ms>-<7 base-36 chars>`, as src/utils/ids.ts makes them.
func generateID(prefix string) string {
	suffix := strconv.FormatUint(rand.Uint64(), 36)
	for len(suffix) < 7 {
		suffix += "0"
	}
	return fmt.Sprintf("%s-%d-%s", prefix, time.Now().UnixMilli(), suffix[:7])
}
