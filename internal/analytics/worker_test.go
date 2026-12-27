package analytics

import (
	"bytes"
	"context"
	"errors"
	"io"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func testQueue(t *testing.T) jobs.Service {
	db, err := store.Open(t.Context(), "sqlite", filepath.Join(t.TempDir(), "reports.db"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err = store.InstallJobs(t.Context(), db.DB); err != nil {
		t.Fatal(err)
	}
	return jobs.Service{Tenant: "east", Repo: store.JobRepository{DB: db}, Limit: 1}
}
func TestBackgroundReports(t *testing.T) {
	p, r, rows := sales()
	q := testQueue(t)
	ctx := t.Context()
	s := Subscription{User: p.User, Report: r, Parameters: Parameters{Filter: map[string]string{"region": "B"}}, At: time.Now().Add(-time.Minute), Cron: "0 12 * * *"}
	id, err := s.Schedule(ctx, q, p)
	if err != nil {
		t.Fatal(err)
	}
	var log []Event
	audit := func(_ context.Context, e Event) error { log = append(log, e); return nil }
	var out bytes.Buffer
	work := func(ctx context.Context, l jobs.Lease) error {
		changed := s
		changed.Report.Version++
		if changed.Export(ctx, l, p, nil, &out, audit, nil) == nil {
			t.Fatal("version drift")
		}
		return s.Export(ctx, l, p, func(yield func(Row) error) error {
			for range 4000 {
				for _, row := range rows {
					if err := yield(row); err != nil {
						return err
					}
				}
			}
			return nil
		}, &out, audit, nil)
	}
	if err = q.Run(ctx, work); err != nil {
		t.Fatal(err)
	}
	state, err := q.Get(ctx, id)
	if err != nil || !state.Next.After(time.Now()) || len(log) != 2 || log[1].Action != "generated" || log[1].Count != 4000 || strings.Contains(out.String(), "r1") || strings.Count(out.String(), "r2") != 4000 {
		t.Fatal(err, log, state.Status)
	}
	s.Widget = &Widget{Name: "monthly", Report: r, Target: "3"}
	if _, err = s.Schedule(ctx, q, p); err != nil {
		t.Fatal(err)
	}
	var events []Indicator
	err = q.Run(ctx, func(ctx context.Context, l jobs.Lease) error {
		return s.Snapshot(ctx, l, p, func(context.Context, Access) ([]Row, error) { return rows, nil }, audit, func(_ context.Context, i Indicator) error { events = append(events, i); return nil })
	})
	if err != nil || len(events) != 1 || !events[0].Alert || events[0].Value != "0.2" {
		t.Fatal(err, events)
	}
	p.Permissions = nil
	if _, err = s.Schedule(ctx, q, p); err == nil {
		t.Fatal("no grant")
	}
}

func TestAuthorizedDownload(t *testing.T) {
	p, r, _ := sales()
	key := bytes.Repeat([]byte{23}, 32)
	now := time.Now().UTC().Truncate(time.Second)
	link, err := r.Link(p, "artifact", key, now, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	var log []Event
	audit := func(_ context.Context, e Event) error { log = append(log, e); return nil }
	var out bytes.Buffer
	read := func(user Access, k []byte, at time.Time, j Audit) error {
		return r.Download(ctx, user, "artifact", link, k, at, j, strings.NewReader("data"), &out)
	}
	for _, edit := range []func(*Access){func(u *Access) { u.User = "eve" }, func(u *Access) { u.Tenant = "other" }, func(u *Access) { u.Permissions = u.Permissions[:1] }, func(u *Access) { u.Permissions = append(u.Permissions, "sales:private") }} {
		other := p
		edit(&other)
		if read(other, key, now, audit) == nil {
			t.Fatal("stale scope")
		}
	}
	if read(p, nil, now, audit) == nil || read(p, key, now.Add(time.Minute), audit) == nil || read(p, key, now, func(context.Context, Event) error { return errors.New("unavailable") }) == nil || out.Len() != 0 {
		t.Fatal("disclosed protected output")
	}
	if err := read(p, key, now, audit); err != nil || out.String() != "data" || len(log) != 1 || log[0].Action != "download" || log[0].Artifact != "artifact" {
		t.Fatal(log, err)
	}
	if err := r.Download(ctx, p, "other", link, key, now, audit, strings.NewReader("data"), io.Discard); err == nil {
		t.Fatal("wrong artifact")
	}
}

func TestImportWorker(t *testing.T) {
	ctx := t.Context()
	q := testQueue(t)
	p := Access{User: "alice", Tenant: "east", Permissions: []string{"costs:import"}}
	b, err := layout().Preview(p, "csv", strings.NewReader("Code,Total,Active\nAB,2,true"), nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = b.Schedule(ctx, q, p, time.Now()); err != nil {
		t.Fatal(err)
	}
	repo := &fakeImport{}
	err = q.Run(ctx, func(ctx context.Context, l jobs.Lease) error {
		other := p
		other.Permissions = nil
		if b.Import(ctx, l, other, repo, 0, nil) == nil || len(repo.rows) > 0 {
			t.Fatal("revoked grant")
		}
		return b.Import(ctx, l, p, repo, 0, nil)
	})
	if err != nil || len(repo.rows) != 1 {
		t.Fatal(err)
	}
}
