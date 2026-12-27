package operations_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
	"github.com/Lurgic-error/kimepop-cli/internal/operations"
	"github.com/Lurgic-error/kimepop-cli/internal/process"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestWorkloadMetrics(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, "sqlite", filepath.Join(t.TempDir(), "metrics.db"), nil, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("INSERT INTO kp_outbox(event_id,body,attempts) VALUES('private','{}',1),('failed','{}',8)"); err != nil {
		t.Fatal(err)
	}
	c := operations.Workload{Outbox: db,
		Jobs: func(context.Context) (jobs.Snapshot, error) {
			return jobs.Snapshot{"private": {Status: "running"}, "two": {Status: "waiting"}, "three": {Status: "done"}, "four": {Status: "failed"}}, nil
		},
		Tasks: func(context.Context) (process.Statistics, error) { return process.Statistics{Overdue: 3}, nil },
		Cache: func() integration.Metrics { return integration.Metrics{Hits: 3, Misses: 1} },
	}
	c.Operation(false, time.Second)
	c.Operation(true, time.Second)
	h := c.Handler(func(r *http.Request) bool { return r.Header.Get("gate") == "scraper" })
	for _, ok := range []bool{false, true} {
		r := httptest.NewRequest("GET", "/metrics/work", nil)
		if ok {
			r.Header.Set("gate", "scraper")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		body, _ := io.ReadAll(w.Result().Body)
		if !ok {
			if w.Code != 403 || strings.Contains(string(body), "kimepop") {
				t.Fatal("no authorization")
			}
			continue
		}
		for _, line := range []string{"kimepop_jobs_active 1", "kimepop_jobs_failed 1", "kimepop_jobs_complete 1", "kimepop_jobs_waiting 1", "kimepop_outbox_pending 2", "kimepop_outbox_failed 1", "kimepop_cache_hit_ratio 0.75", "kimepop_sla_overdue 3", "kimepop_operations_total 2", "kimepop_operations_failed_total 1", "kimepop_operation_seconds_total 2"} {
			if !strings.Contains(string(body), line) || strings.Contains(string(body), "private") {
				t.Errorf("missing or unsafe %s", line)
			}
		}
	}
}
