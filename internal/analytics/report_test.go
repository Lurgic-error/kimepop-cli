package analytics

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func sales() (Access, Report, []Row) {
	user := Access{User: "alice", Department: "north", Tenant: "east", Permissions: []string{"sales:view", "sales:export", "sales:subscribe"}}
	report := Report{Tenant: "east", Name: "sales", Title: "Sales", Version: 1, Fields: []Column{{"id", "ID", ""}, {"period", "Month", ""}, {"region", "Region", ""}, {"total", "Value", ""}, {"private", "Private", "sales:private"}}, Measure: "total", Group: "region", Period: "period", ID: "id", Owner: "alice", Department: "north"}
	rows := []Row{
		{"id": "r1", "period": "2026-01", "region": "A", "total": "0.10", "private": "secret"},
		{"id": "r2", "period": "2026-01", "region": "B", "total": "0.20", "private": "secret"},
		{"id": "r3", "period": "2026-02", "region": "A", "total": "1.30", "private": "secret"},
	}
	return user, report, rows
}
func TestReportPolicy(t *testing.T) {
	user, r, rows := sales()
	q := Parameters{Filter: map[string]string{"region": "A"}}
	report, err := r.Analyze(user, rows, q)
	if err != nil || len(report.Rows) != 2 || report.Rows[0]["private"] != nil || report.Total.Sum != "1.4" {
		t.Fatal(report, err)
	}
	report, err = r.Analyze(user, rows, Parameters{})
	if err != nil || report.Total.Count != 3 || report.Total.Sum != "1.6" || report.Total.Minimum != "0.1" || report.Total.Maximum != "1.3" || report.Pivot["B"]["2026-01"].Sum != "0.2" || report.Series[0].Value != "0.3" || report.Series[1].Change != "1" {
		t.Fatal(report, err)
	}
	for _, format := range []string{"pdf", "xlsx", "csv"} {
		data, err := r.Export(user, rows, Parameters{Select: []string{"r1", "r3"}}, format)
		if err != nil || len(data) < 50 || bytes.Contains(data, []byte("secret")) {
			t.Fatal(format, err)
		}
		if format == "csv" && (bytes.Contains(data, []byte("r2")) || !bytes.Contains(data, []byte("r3"))) {
			t.Fatal("selection")
		}
	}
	small, err := r.Preview(user, rows, Parameters{}, 1)
	if err != nil || len(small.Rows) != 1 {
		t.Fatal(err)
	}
	if _, err := r.Analyze(user, rows, Parameters{Filter: map[string]string{"private": "secret"}}); err == nil {
		t.Fatal("inference")
	}
	bad := r
	bad.Group = "private"
	if _, err := bad.Analyze(user, rows, Parameters{}); err == nil {
		t.Fatal("hidden grouping")
	}
	for _, edit := range []func(*Access){func(p *Access) { p.User = "other" }, func(p *Access) { p.Department = "west" }, func(p *Access) { p.Tenant = "other" }, func(p *Access) { p.Permissions = nil }} {
		other := user
		edit(&other)
		if _, err = r.Analyze(other, rows, Parameters{}); err == nil {
			t.Fatal("scope bypass")
		}
	}
}
func TestStreamingReport(t *testing.T) {
	user, r, rows := sales()
	var out bytes.Buffer
	var count int
	rows[0]["region"] = "=formula"
	err := r.Stream(t.Context(), user, Parameters{}, func(yield func(Row) error) error {
		for range 10000 {
			if err := yield(rows[0]); err != nil {
				return err
			}
		}
		return nil
	}, &out, func(n int) { count = n })
	if err != nil || count != 10000 || !strings.Contains(out.String(), "'=formula") || strings.Contains(out.String(), "secret") {
		t.Fatal(count, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if r.Stream(ctx, user, Parameters{}, func(yield func(Row) error) error { return yield(rows[0]) }, &out, nil) == nil {
		t.Fatal("uncancellable")
	}
}

func TestIndicators(t *testing.T) {
	user, report, rows := sales()
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	user.ScopeRevision = "current"
	widget := Widget{Report: report, Name: "monthly", Target: "2", TTL: time.Minute}
	var cache Cache
	calls := 0
	load := func(_ context.Context, p Access) ([]Row, error) { calls++; return rows, nil }
	run := func(p Access, q Parameters) Indicator {
		t.Helper()
		x, err := cache.Snapshot(t.Context(), p, widget, q, at, load)
		if err != nil {
			t.Fatal(err)
		}
		return x
	}
	a := run(user, Parameters{})
	if a.Met || !a.Alert || a.Value != "1.3" || a.Previous != "0.3" || a.Change != "1" || a.Explanation == "" || !a.AsOf.Equal(at) || len(a.Points) != 2 {
		t.Fatal(a)
	}
	a.Points[0].Value = "edited"
	cached := run(user, Parameters{})
	if calls != 1 || cached.Points[0].Value != "0.3" {
		t.Fatal("cache")
	}
	at = at.Add(2 * time.Minute)
	if run(user, Parameters{}).AsOf != at || calls != 2 {
		t.Fatal("freshness")
	}
	if run(user, Parameters{Filter: map[string]string{"region": "B"}}).Value != "0.2" {
		t.Fatal("filter")
	}
	other := user
	other.ScopeRevision = "changed"
	if _, err := cache.Snapshot(t.Context(), other, widget, Parameters{}, at, func(context.Context, Access) ([]Row, error) { return nil, nil }); err == nil {
		t.Fatal("revoked assignment")
	}
	other.User = "other"
	if _, err := cache.Snapshot(t.Context(), other, widget, Parameters{}, at, load); err == nil {
		t.Fatal("cache leak")
	}
	api := cache.Handler(widget, func(r *http.Request) (Access, error) { return user, nil }, load)
	for _, path := range []string{"/api/v1/dashboard/monthly", "/api/v1/dashboard/monthly/2026-01"} {
		w := httptest.NewRecorder()
		api.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 200 || !json.Valid(w.Body.Bytes()) || strings.Contains(w.Body.String(), "secret") {
			t.Fatal(path, w.Code)
		}
		if strings.HasSuffix(path, "01") && (!strings.Contains(w.Body.String(), "r2") || strings.Contains(w.Body.String(), "r3")) {
			t.Fatal("drill down")
		}
	}
}

func TestDashboardScope(t *testing.T) {
	p, r, rows := sales()
	var c Cache
	w := Widget{Name: "monthly", Report: r, TTL: time.Minute, Target: "1"}
	load := func(context.Context, Access) ([]Row, error) { return rows, nil }
	run := func() (Indicator, error) { return c.Snapshot(t.Context(), p, w, Parameters{}, time.Now(), load) }
	if _, err := run(); err != nil {
		t.Fatal(err)
	}
	rows = nil
	if _, err := run(); err == nil {
		t.Fatal("cached assignment without explicit scope revision")
	}
}
