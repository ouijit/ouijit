package projects

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
	"github.com/ouijit/ouijit/ouid-go/internal/wire"
)

const (
	maxIconBytes   = 10 * 1024 * 1024
	maxIconPixels  = 50_000_000
	maxIconRequest = (maxIconBytes*4+2)/3 + 1024
	squareTimeout  = 30 * time.Second
	noApp          = "Ouijit has to be open to set a project image"
)

type iconResult struct {
	Success bool   `json:"success"`
	Problem string `json:"problem,omitempty"`
	Error   string `json:"error,omitempty"`
}

var notAnImage = iconResult{Problem: "format", Error: "Not a PNG or JPEG image"}

func iconURL(file string) string { return "ouijit-icon://project/" + file }

var pngMagic = []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}

func formatOf(b []byte) string {
	if bytes.HasPrefix(b, pngMagic) {
		return "png"
	}
	if bytes.HasPrefix(b, []byte{0xff, 0xd8, 0xff}) {
		return "jpeg"
	}
	return ""
}

func u16(b []byte, at int, little bool) (int, bool) {
	if at < 0 || at+2 > len(b) {
		return 0, false
	}
	if little {
		return int(binary.LittleEndian.Uint16(b[at:])), true
	}
	return int(binary.BigEndian.Uint16(b[at:])), true
}

func u32(b []byte, at int, little bool) (int, bool) {
	if at < 0 || at+4 > len(b) {
		return 0, false
	}
	if little {
		return int(binary.LittleEndian.Uint32(b[at:])), true
	}
	return int(binary.BigEndian.Uint32(b[at:])), true
}

// jpegSegments are the offsets of the markers before the image data, stopping at the first malformed one.
func jpegSegments(b []byte) []int {
	var out []int
	for at := 2; at+4 <= len(b) && b[at] == 0xff && b[at+1] != 0xda; {
		if b[at+1] == 0xff {
			at++
			continue
		}
		out = append(out, at)
		n, _ := u16(b, at+2, false)
		at += 2 + n
	}
	return out
}

func jpegOrientation(b []byte) int {
	exif := []byte("Exif\x00\x00")
	for _, at := range jpegSegments(b) {
		if b[at+1] == 0xe1 && at+10 <= len(b) && bytes.Equal(b[at+4:at+10], exif) {
			return exifOrientation(b, at+10)
		}
	}
	return 1
}

// pngOrientation reads eXIf only from before the image data, as Chromium does.
func pngOrientation(b []byte) int {
	for at := 8; at+8 <= len(b); {
		n, _ := u32(b, at, false)
		switch string(b[at+4 : at+8]) {
		case "eXIf":
			return exifOrientation(b, at+8)
		case "IDAT":
			return 1
		}
		at += 12 + n
	}
	return 1
}

func exifOrientation(b []byte, tiff int) int {
	order, ok := u16(b, tiff, false)
	if !ok {
		return 1
	}
	little := order == 0x4949
	off, ok := u32(b, tiff+4, little)
	if !ok {
		return 1
	}
	ifd := tiff + off
	count, ok := u16(b, ifd, little)
	if !ok {
		return 1
	}
	for i := 0; i < count; i++ {
		entry := ifd + 2 + i*12
		tag, ok := u16(b, entry, little)
		if !ok {
			return 1
		}
		if tag != 0x0112 {
			continue
		}
		o, ok := u16(b, entry+8, little)
		if !ok || o < 1 || o > 8 {
			return 1
		}
		return o
	}
	return 1
}

// declaredPixels is width times height as the header declares them, 0 when it declares none.
func declaredPixels(b []byte, format string) int {
	if format == "png" {
		if len(b) < 24 {
			return 0
		}
		w, _ := u32(b, 16, false)
		h, _ := u32(b, 20, false)
		return w * h
	}
	for _, at := range jpegSegments(b) {
		m := b[at+1]
		if m >= 0xc0 && m <= 0xcf && m != 0xc4 && m != 0xc8 && m != 0xcc && at+9 <= len(b) {
			h, _ := u16(b, at+5, false)
			w, _ := u16(b, at+7, false)
			return w * h
		}
	}
	return 0
}

var (
	transparentMu sync.Mutex
	transparent   = map[string]bool{}
)

// iconIsTransparent is whether the icon is a shape on transparency, judged by
// its edge pixels. A file is named by its content's hash, so the answer keeps.
func iconIsTransparent(file string) bool {
	transparentMu.Lock()
	known, ok := transparent[file]
	transparentMu.Unlock()
	if ok {
		return known
	}
	f, err := os.Open(filepath.Join(paths.ProjectIconsDir(), file))
	if err != nil {
		return false
	}
	defer f.Close()
	img, err := png.Decode(f)
	if err != nil {
		return false
	}
	answer := edgeSeeThrough(img)
	transparentMu.Lock()
	transparent[file] = answer
	transparentMu.Unlock()
	return answer
}

func edgeSeeThrough(img image.Image) bool {
	bounds := img.Bounds()
	seeThrough := func(x, y int) bool {
		_, _, _, a := img.At(x, y).RGBA()
		return a>>8 < 250
	}
	for x := bounds.Min.X; x < bounds.Max.X; x++ {
		if seeThrough(x, bounds.Min.Y) || seeThrough(x, bounds.Max.Y-1) {
			return true
		}
	}
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		if seeThrough(bounds.Min.X, y) || seeThrough(bounds.Max.X-1, y) {
			return true
		}
	}
	return false
}

var (
	squareMu   sync.Mutex
	nextSquare int64
	squares    = map[int64]chan []byte{}
)

var errNoApp = errors.New(noApp)

// squareInApp asks the app for an upright square PNG of the image: cropping
// and scaling need Chromium's decoder. Nil when the app could not decode it.
func squareInApp(img []byte, orientation int) ([]byte, error) {
	if !ipc.HasClients() {
		return nil, errNoApp
	}
	ch := make(chan []byte, 1)
	squareMu.Lock()
	nextSquare++
	id := nextSquare
	squares[id] = ch
	squareMu.Unlock()
	defer func() {
		squareMu.Lock()
		delete(squares, id)
		squareMu.Unlock()
	}()
	ipc.Push("project-icon:square", map[string]any{"id": id, "image": wire.Bytes(img), "orientation": orientation})
	select {
	case png := <-ch:
		return png, nil
	case <-time.After(squareTimeout):
		return nil, errNoApp
	}
}

func answerSquare(a ipc.Args) (any, error) {
	id := a.Int(0)
	var png []byte
	if !a.IsNull(1) {
		png = a.Bytes(1)
	}
	squareMu.Lock()
	ch, ok := squares[id]
	squareMu.Unlock()
	if ok {
		select {
		case ch <- png:
		default:
		}
	}
	return nil, nil
}

// Projects given the same picture share its file, so a change that deletes it
// must not run while another is about to point a project at it.
var iconChanges sync.Mutex

func writeIcon(png []byte) (string, error) {
	sum := sha256.Sum256(png)
	file := hex.EncodeToString(sum[:]) + ".png"
	dir := paths.ProjectIconsDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	target := filepath.Join(dir, file)
	if err := os.WriteFile(target+".tmp", png, 0o644); err != nil {
		return "", err
	}
	return file, os.Rename(target+".tmp", target)
}

func pointIconAt(project string, icon func() (string, error)) (iconResult, error) {
	iconChanges.Lock()
	defer iconChanges.Unlock()
	var old *string
	if err := store.DB().QueryRow(`SELECT icon_image FROM projects WHERE path = ?`, project).Scan(&old); err != nil {
		return iconResult{Problem: "project", Error: "No project at " + project}, nil
	}
	file, err := icon()
	if err != nil {
		return iconResult{}, err
	}
	var value any
	if file != "" {
		value = file
	}
	if _, err := store.DB().Exec(`UPDATE projects SET icon_image = ? WHERE path = ?`, value, project); err != nil {
		return iconResult{}, err
	}
	if old != nil {
		deleteIfUnused(*old)
	}
	return iconResult{Success: true}, nil
}

func deleteIfUnused(file string) {
	var one int
	if file == "" || store.DB().QueryRow(`SELECT 1 FROM projects WHERE icon_image = ?`, file).Scan(&one) == nil {
		return
	}
	_ = os.Remove(filepath.Join(paths.ProjectIconsDir(), file))
}

func setIcon(project string, source []byte) (iconResult, error) {
	if len(source) > maxIconBytes {
		return iconResult{Problem: "size", Error: "The image is over 10 MB"}, nil
	}
	format := formatOf(source)
	if format == "" {
		return notAnImage, nil
	}
	pixels := declaredPixels(source, format)
	if pixels == 0 {
		return notAnImage, nil
	}
	if pixels > maxIconPixels {
		return iconResult{Problem: "pixels", Error: "The image is over 50 megapixels"}, nil
	}
	orientation := pngOrientation(source)
	if format == "jpeg" {
		orientation = jpegOrientation(source)
	}
	square, err := squareInApp(source, orientation)
	if err != nil {
		return iconResult{}, err
	}
	if square == nil {
		return notAnImage, nil
	}
	return pointIconAt(project, func() (string, error) { return writeIcon(square) })
}

func clearIcon(project string) (iconResult, error) {
	return pointIconAt(project, func() (string, error) { return "", nil })
}

func iconChange(result iconResult, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	if !result.Success {
		status := 400
		if result.Problem == "project" {
			status = 404
		}
		return nil, api.Errorf(status, "%s", result.Error)
	}
	return result, nil
}

func init() {
	ipc.Handle("project:set-icon", func(a ipc.Args) (any, error) { return setIcon(a.String(0), a.Bytes(1)) })
	ipc.Handle("project:clear-icon", func(a ipc.Args) (any, error) { return clearIcon(a.String(0)) })
	ipc.Handle("project-icon:squared", answerSquare)

	api.Handle("PUT", "projects/icon", func(r *api.Request) (any, error) {
		encoded, ok := r.Str("image")
		if !ok {
			return nil, api.Errorf(400, "Missing image in body")
		}
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		source, _ := base64.StdEncoding.DecodeString(encoded)
		return iconChange(setIcon(project, source))
	}, api.Mutating(), api.MaxBody(maxIconRequest))
	api.Handle("DELETE", "projects/icon", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		return iconChange(clearIcon(project))
	}, api.Mutating())
}
