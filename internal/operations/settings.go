package operations

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type Rollout struct {
	Environment string         `json:"environment"`
	Revision    uint64         `json:"revision"`
	Flags       map[string]int `json:"flags"`
}
type Change struct {
	Revision uint64
	At       time.Time
	Digest   [32]byte
}
type Settings struct {
	mu      sync.RWMutex
	current Rollout
	changes []Change
}

var errBadSettings = errors.New("invalid service settings")
var flagName = regexp.MustCompile(`^[a-z][a-z0-9._-]{0,63}$`)

func readBounded(path string, secret bool) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, errBadSettings
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil || !stat.Mode().IsRegular() || secret && stat.Mode().Perm()&0037 != 0 {
		return nil, errBadSettings
	}
	b, err := io.ReadAll(io.LimitReader(f, 65537))
	if err != nil || len(b) > 65536 || len(b) == 0 {
		return nil, errBadSettings
	}
	return b, nil
}

// LoadSecrets resolves mounted credentials once before constructing clients.
// Never mix an inline credential and a mounted value.
func LoadSecrets() error {
	pending := map[string]string{}
	for _, name := range strings.Fields("JWT_SECRET DATABASE_URL KIMEPOP_VAULT_TOKEN KIMEPOP_FIELD_KEYS KIMEPOP_LDAP_PASSWORD") {
		path := os.Getenv(name + "_FILE")
		if path == "" {
			continue
		}
		raw, err := readBounded(path, true)
		if err != nil || os.Getenv(name) != "" {
			return errBadSettings
		}
		v := strings.TrimSuffix(string(raw), "\n")
		clear(raw)
		if v == "" || strings.ContainsRune(v, 0) {
			return errBadSettings
		}
		pending[name] = v
	}
	// Never fall back to a process-wide SQLite default for a tenant.
	if _, configured := os.LookupEnv("KIMEPOP_TENANT_MODE"); configured &&
		strings.TrimSpace(os.Getenv("DATABASE_URL")) == "" && strings.TrimSpace(pending["DATABASE_URL"]) == "" {
		return errBadSettings
	}
	for k, v := range pending {
		if os.Setenv(k, v) != nil {
			return errBadSettings
		}
	}
	return nil
}

// Reload only accepts increasing revisions. Key material and access policies
// are intentionally outside the feature flag document.
func (s *Settings) Reload(path, environment string) error {
	b, err := readBounded(path, false)
	if err != nil || schema.CheckJSON(b) != nil {
		return errBadSettings
	}
	var next Rollout
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if d.Decode(&next) != nil || next.Environment != environment || !flagName.MatchString(environment) || next.Flags == nil {
		return errBadSettings
	}
	var raw struct {
		Flags map[string]*int `json:"flags"`
	}
	if json.Unmarshal(b, &raw) != nil {
		return errBadSettings
	}
	for k, n := range next.Flags {
		if !flagName.MatchString(k) || raw.Flags[k] == nil || n < 0 || n > 100 {
			return errBadSettings
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if next.Revision <= s.current.Revision {
		return errBadSettings
	}
	s.current = next
	s.changes = append(s.changes, Change{next.Revision, time.Now().UTC(), sha256.Sum256(b)})
	if len(s.changes) > 256 {
		s.changes = s.changes[1:]
	}
	return nil
}
func (s *Settings) History() []Change {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return slices.Clone(s.changes)
}
func (s *Settings) Enabled(name, subject string) bool {
	if s == nil || subject == "" {
		return false
	}
	s.mu.RLock()
	percent := s.current.Flags[name]
	s.mu.RUnlock()
	hash := sha256.Sum256([]byte(name + "\x00" + subject))
	return int(binary.BigEndian.Uint32(hash[:])%100) < percent
}

type settingsKey struct{}

func (s *Settings) Handler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), settingsKey{}, s)))
	})
}
func Feature(ctx context.Context, name, subject string) bool {
	s, _ := ctx.Value(settingsKey{}).(*Settings)
	return s.Enabled(name, subject)
}

// Certificate reads the current pair on every new TLS handshake.
func Certificate(cert, key string) func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	return func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
		pair, err := tls.LoadX509KeyPair(cert, key)
		if err != nil {
			return nil, errBadSettings
		}
		return &pair, nil
	}
}
