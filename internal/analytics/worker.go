package analytics

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
)

// Persist this immutable definition by its ID in the owning service. The
// queue stores the ID alone. Resolve current grants again for every lease.
type Subscription struct {
	User       string
	Report     Report
	Parameters Parameters
	At         time.Time
	Cron       string
	Widget     *Widget
}
type Event struct {
	Tenant, Actor, Report, Artifact, Action string
	Version, Count                          int
	At                                      time.Time
}
type Audit func(context.Context, Event) error

func (s Subscription) spec(p Access) (jobs.Spec, error) {
	r := s.Report
	if s.User != p.User || !p.allows(r.Tenant, r.Name+":subscribe") {
		return jobs.Spec{}, errInput
	}
	if _, err := r.project(p, s.Parameters, s.Widget == nil); err != nil {
		return jobs.Spec{}, err
	}
	kind := "export"
	if s.Widget != nil {
		kind = "indicator"
		a, _ := json.Marshal(r)
		b, _ := json.Marshal(s.Widget.Report)
		if string(a) != string(b) {
			return jobs.Spec{}, errInput
		}
	}
	s.At = s.At.UTC()
	data, err := json.Marshal(s)
	if err != nil {
		return jobs.Spec{}, err
	}
	return jobs.Spec{ID: fmt.Sprintf("%x", sha256.Sum256(data)), Kind: kind, Cron: s.Cron, At: s.At, Timeout: time.Hour, Tries: 3}, nil
}
func (s Subscription) Schedule(ctx context.Context, q jobs.Service, p Access) (string, error) {
	spec, err := s.spec(p)
	if err != nil || p.Tenant != q.Tenant {
		return "", errInput
	}
	return spec.ID, q.Schedule(ctx, spec)
}

func (s Subscription) execute(ctx context.Context, l jobs.Lease, p Access, kind string, audit Audit, fn func() (int, error)) error {
	spec, err := s.spec(p)
	if err != nil || audit == nil || l.Token == "" || spec.Kind != kind || l.Kind != kind || spec.ID != l.ID || l.Tenant != p.Tenant {
		return errInput
	}
	e := Event{Tenant: p.Tenant, Actor: p.User, Report: s.Report.Name, Version: s.Report.Version, Artifact: l.ID, Action: "started", At: time.Now().UTC()}
	if err := audit(ctx, e); err != nil {
		return err
	}
	e.Count, err = fn()
	e.Action = "generated"
	if err != nil {
		e.Action = "failed"
	}
	e.At = time.Now().UTC()
	return errors.Join(err, audit(ctx, e))
}

// Export writes to private staging. Publish the staged artifact only on success.
func (s Subscription) Export(ctx context.Context, l jobs.Lease, p Access, src Source, out io.Writer, audit Audit, progress func(int)) error {
	return s.execute(ctx, l, p, "export", audit, func() (int, error) {
		if src == nil || out == nil {
			return 0, errInput
		}
		total := 0
		err := s.Report.Stream(ctx, p, s.Parameters, src, out, func(n int) {
			total = n
			if progress != nil {
				progress(n)
			}
		})
		return total, err
	})
}
func (s Subscription) Snapshot(ctx context.Context, l jobs.Lease, p Access, load Load, audit Audit, publish func(context.Context, Indicator) error) error {
	return s.execute(ctx, l, p, "indicator", audit, func() (int, error) {
		if publish == nil {
			return 0, errInput
		}
		var c Cache
		result, err := c.Snapshot(ctx, p, *s.Widget, s.Parameters, time.Now().UTC(), load)
		if err != nil {
			return 0, err
		}
		return len(result.Points), publish(ctx, result)
	})
}
func (b Batch) Schedule(ctx context.Context, q jobs.Service, p Access, at time.Time) error {
	if b.Author != p.User || b.Tenant != q.Tenant || !p.allows(b.Tenant, b.Mapping.Name+":import") || len(b.Errors) != 0 || len(b.Rows) == 0 || b.ID != b.fingerprint() {
		return errInput
	}
	return q.Schedule(ctx, jobs.Spec{ID: b.ID, Kind: "import", At: at, Timeout: time.Hour, Tries: 3})
}
func (b *Batch) Import(ctx context.Context, l jobs.Lease, p Access, r ImportRepository, chunk int, progress func(int)) error {
	if l.ID != b.ID || l.Token == "" || l.Kind != "import" || l.Tenant != b.Tenant {
		return errInput
	}
	return b.Apply(ctx, p, r, chunk, progress)
}

func (r Report) sign(p Access, artifact string, key []byte, expiry string) (string, error) {
	if len(key) < 32 || artifact == "" || len(artifact) > 256 {
		return "", errInput
	}
	if _, err := r.project(p, Parameters{}, true); err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, key)
	if err := json.NewEncoder(mac).Encode([]any{"report-v1", r, p, artifact, expiry}); err != nil {
		return "", err
	}
	return expiry + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}
func (r Report) Link(p Access, artifact string, key []byte, now time.Time, ttl time.Duration) (string, error) {
	if ttl < time.Second || ttl > 24*time.Hour || now.IsZero() {
		return "", errInput
	}
	return r.sign(p, artifact, key, strconv.FormatInt(now.Add(ttl).Unix(), 10))
}

// Download expects an authenticated principal and an immutable, service-scoped
// artifact. Recheck row-level access before opening the corresponding reader.
func (r Report) Download(ctx context.Context, p Access, artifact, token string, key []byte, now time.Time, audit Audit, src io.Reader, out io.Writer) error {
	if audit == nil || now.IsZero() || len(token) > 128 || src == nil || out == nil {
		return errInput
	}
	expiry, _, ok := strings.Cut(token, ".")
	until, err := strconv.ParseInt(expiry, 10, 64)
	if !ok || err != nil || now.Unix() >= until {
		return errInput
	}
	expected, err := r.sign(p, artifact, key, expiry)
	if err != nil || !hmac.Equal([]byte(expected), []byte(token)) {
		return errInput
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if err = audit(ctx, Event{Tenant: p.Tenant, Actor: p.User, Report: r.Name, Version: r.Version, Action: "download", Artifact: artifact, At: now}); err != nil {
		return err
	}
	_, err = io.Copy(out, src)
	return err
}
