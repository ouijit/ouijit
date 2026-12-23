package linear

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

const (
	credentialKey = "linear:credential"
	envVar        = "LINEAR_API_KEY"
	relayedPrefix = "relayed:"
	noKeychain    = "No keychain available to encrypt the key. Set " + envVar + " in your environment instead."
)

var errKeychainUnavailable = errors.New("The keychain cannot be used without asking")

type keychain interface {
	read(account string) (string, error)
	write(account, secret string) error
	remove(account string) error
}

// credentialKeyFor is where a project's own key lives; the app-wide one keeps the unsuffixed name.
func credentialKeyFor(project string) string {
	if project == "" {
		return credentialKey
	}
	return credentialKey + ":" + project
}

func isCredentialKey(key string) bool {
	return key == credentialKey || strings.HasPrefix(key, credentialKey+":")
}

type credential struct {
	apiKey  string
	storage string
	source  string
}

var (
	setupOnce sync.Once
	items     keychain
	local     bool
)

// setup picks where keys are kept: a Mac's keychain, an item per user-data
// directory so a dev build's key does not replace the installed app's. A local
// ouid with no keychain leaves the rows an Electron ouid wrote, which only the
// app can decrypt, and sends Linear's requests through the app.
func setup() {
	setupOnce.Do(func() {
		for _, a := range os.Args[1:] {
			if a == "--local" {
				local = true
			}
		}
		items = macKeychain("Ouijit")
	})
}

func account(key string) string {
	sum := sha256.Sum256([]byte(paths.UserData()))
	return key + "@" + hex.EncodeToString(sum[:])[:8]
}

func storeAvailable() bool {
	setup()
	return items != nil
}

func storeRead(key string) string {
	setup()
	if items == nil {
		return ""
	}
	secret, err := items.read(account(key))
	if err != nil {
		log.Warn("Keychain unavailable; reading Linear key elsewhere", "key", key)
		return ""
	}
	return secret
}

func storeWrite(key, apiKey string) error {
	setup()
	if items == nil {
		if apiKey != "" {
			return errors.New(noKeychain)
		}
		return store.DeleteGlobalSetting(key)
	}
	var err error
	if apiKey != "" {
		err = items.write(account(key), apiKey)
	} else {
		err = items.remove(account(key))
	}
	if errors.Is(err, errKeychainUnavailable) {
		return errors.New("The keychain is locked. Unlock it and try again.")
	}
	return err
}

func relayReady() bool {
	setup()
	if !ipc.HasClients() {
		return false
	}
	if !local {
		return true
	}
	return items == nil && len(legacyRows()) > 0
}

// readCredential is the project's own key, else the app's, else the
// environment's, else the machine it is reached from.
func readCredential(project string) *credential {
	if project != "" {
		if own := storeRead(credentialKeyFor(project)); own != "" {
			return &credential{own, "keychain", "project"}
		}
	}
	if shared := storeRead(credentialKey); shared != "" {
		return &credential{shared, "keychain", "app"}
	}
	if env := strings.TrimSpace(os.Getenv(envVar)); env != "" {
		return &credential{env, "environment", "app"}
	}
	if relayReady() {
		return &credential{relayedPrefix + project, "relayed", "app"}
	}
	return nil
}

// maskCredential is enough of the key to recognise and never enough to use.
func maskCredential(apiKey string) string {
	tail := apiKey[max(0, len(apiKey)-4):]
	if len(apiKey) > 12 {
		return apiKey[:8] + "••••" + tail
	}
	return "••••" + tail
}

func writeCredential(apiKey, project string) map[string]any {
	key := credentialKeyFor(project)
	trimmed := strings.TrimSpace(apiKey)
	if err := storeWrite(key, trimmed); err != nil {
		return map[string]any{"success": false, "error": err.Error()}
	}
	if trimmed == "" {
		_ = store.DeleteGlobalSetting(key)
		_ = store.DeleteGlobalSetting(handedOverKey(key))
	}
	return map[string]any{"success": true}
}

type legacyRow struct {
	Key        string `json:"key"`
	Ciphertext string `json:"ciphertext"`
}

func legacyRows() []legacyRow {
	rows, err := store.GlobalSettingsWithPrefix(credentialKey)
	if err != nil {
		return nil
	}
	out := []legacyRow{}
	for k, v := range rows {
		if isCredentialKey(k) && v != "" {
			out = append(out, legacyRow{k, v})
		}
	}
	return out
}

func handedOverKey(key string) string { return "linear:handed-over:" + key }

func fingerprint(ciphertext string) string {
	sum := sha256.Sum256([]byte(ciphertext))
	return hex.EncodeToString(sum[:])
}

// legacyCredentials is the keys an Electron ouid left encrypted in
// global_settings that have not been handed over since they last changed.
func legacyCredentials() []legacyRow {
	out := []legacyRow{}
	for _, r := range legacyRows() {
		if handed, _ := store.GlobalSetting(handedOverKey(r.Key)); handed != fingerprint(r.Ciphertext) {
			out = append(out, r)
		}
	}
	return out
}

// adoptLegacyCredential keeps a key the app decrypted. A key already kept wins
// over a row seen for the first time; a row changed since it was handed over
// was pasted into an older app later.
func adoptLegacyCredential(key, apiKey string) map[string]bool {
	no := map[string]bool{"adopted": false}
	if !isCredentialKey(key) || !storeAvailable() {
		return no
	}
	row, _ := store.GlobalSetting(key)
	handed, _ := store.GlobalSetting(handedOverKey(key))
	changedSince := row != "" && handed != "" && handed != fingerprint(row)
	if changedSince || storeRead(key) == "" {
		if err := storeWrite(key, strings.TrimSpace(apiKey)); err != nil {
			log.Warn("could not keep the Linear key handed over", "key", key)
			return no
		}
	}
	if storeRead(key) == "" {
		return no
	}
	if row != "" {
		_ = store.SetGlobalSetting(handedOverKey(key), fingerprint(row))
	}
	invalidateCredentials("")
	return map[string]bool{"adopted": true}
}

type Viewer struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	DisplayName   string `json:"displayName"`
	AvatarURL     string `json:"avatarUrl,omitempty"`
	WorkspaceID   string `json:"workspaceId"`
	WorkspaceName string `json:"workspaceName"`
}

const viewerQuery = `
query {
  viewer { ` + userFields + ` }
  organization { id name }
}`

func fetchViewer(apiKey string) (*Viewer, error) {
	var data struct {
		Viewer struct {
			ID, Name, DisplayName string
			AvatarURL             *string `json:"avatarUrl"`
		} `json:"viewer"`
		Organization struct{ ID, Name string } `json:"organization"`
	}
	if err := request(apiKey, viewerQuery, nil, true, &data); err != nil {
		return nil, err
	}
	v := &Viewer{ID: data.Viewer.ID, Name: data.Viewer.Name, DisplayName: data.Viewer.DisplayName,
		WorkspaceID: data.Organization.ID, WorkspaceName: data.Organization.Name}
	if data.Viewer.AvatarURL != nil {
		v.AvatarURL = *data.Viewer.AvatarURL
	}
	return v, nil
}

// A viewer answer, or the error that stopped it, kept per project for the life
// of the process, as gh's auth is; a rate limit passes, so it is not kept.
type viewerAnswer struct {
	viewer *Viewer
	err    *Error
	done   chan struct{}
}

var (
	viewersMu sync.Mutex
	viewers   = map[string]*viewerAnswer{}
)

const appEntry = "\x00app"

func invalidateCredentials(project string) {
	viewersMu.Lock()
	defer viewersMu.Unlock()
	if project != "" {
		delete(viewers, project)
	} else {
		viewers = map[string]*viewerAnswer{}
	}
}

// resolveViewer is nil, nil where there is no key.
func resolveViewer(project string, recheck bool) (*Viewer, *Error) {
	entry := project
	if entry == "" {
		entry = appEntry
	}
	viewersMu.Lock()
	a, ok := viewers[entry]
	if recheck || !ok {
		a = &viewerAnswer{done: make(chan struct{})}
		viewers[entry] = a
		viewersMu.Unlock()
		a.viewer, a.err = loadViewer(project)
		if a.err != nil && a.err.Kind == "rate-limited" {
			viewersMu.Lock()
			if viewers[entry] == a {
				delete(viewers, entry)
			}
			viewersMu.Unlock()
		}
		close(a.done)
	} else {
		viewersMu.Unlock()
		<-a.done
	}
	return a.viewer, a.err
}

func loadViewer(project string) (*Viewer, *Error) {
	c := readCredential(project)
	if c == nil {
		return nil, nil
	}
	v, err := fetchViewer(c.apiKey)
	if err != nil {
		var le *Error
		if errors.As(err, &le) {
			return nil, le
		}
		return nil, &Error{Kind: "unknown", Message: "Could not check the Linear API key."}
	}
	return v, nil
}
