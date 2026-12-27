// Package operations connects service-owned measurements to protected scrapes.
package operations

import (
	"context"
	"fmt"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
	"github.com/Lurgic-error/kimepop-cli/internal/process"
)

type Backlog interface {
	OutboxCounts(context.Context) (pending, failed int64, err error)
}
type Workload struct {
	Outbox                   Backlog
	Jobs                     func(context.Context) (jobs.Snapshot, error)
	Tasks                    func(context.Context) (process.Statistics, error)
	Cache                    func() integration.Metrics
	count, failures, elapsed atomic.Uint64
}

func (c *Workload) Operation(success bool, elapsed time.Duration) {
	c.count.Add(1)
	if !success {
		c.failures.Add(1)
	}
	if elapsed > 0 {
		c.elapsed.Add(uint64(elapsed))
	}
}
func (c *Workload) Handler(permit func(*http.Request) bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		if r.Method != "GET" || permit == nil || !permit(r) {
			w.WriteHeader(403)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		var active, waiting, done, failed int
		var pending, dead int64
		var tasks process.Statistics
		var cache integration.Metrics
		var err error
		if c.Outbox != nil {
			pending, dead, err = c.Outbox.OutboxCounts(ctx)
			if err != nil {
				w.WriteHeader(503)
				return
			}
		}
		if c.Jobs != nil {
			snapshot, err := c.Jobs(ctx)
			if err != nil {
				w.WriteHeader(503)
				return
			}
			for _, v := range snapshot {
				switch v.Status {
				case "running":
					active++
				case "waiting":
					waiting++
				case "failed":
					failed++
				case "done":
					done++
				}
			}
		}
		if c.Tasks != nil {
			tasks, err = c.Tasks(ctx)
			if err != nil {
				w.WriteHeader(503)
				return
			}
		}
		if c.Cache != nil {
			cache = c.Cache()
		}
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		write := func(name string, v any) { fmt.Fprintln(w, "kimepop_"+name, v) }
		if c.Outbox != nil {
			write("outbox_pending", pending)
			write("outbox_failed", dead)
		}
		if c.Jobs != nil {
			write("jobs_active", active)
			write("jobs_waiting", waiting)
			write("jobs_failed", failed)
			write("jobs_complete", done)
		}
		if c.Tasks != nil {
			write("sla_overdue", tasks.Overdue)
		}
		if c.Cache != nil {
			write("cache_hit_ratio", float64(cache.Hits)/float64(max(1, cache.Hits+cache.Misses)))
		}
		write("operations_total", c.count.Load())
		write("operations_failed_total", c.failures.Load())
		write("operation_seconds_total", float64(c.elapsed.Load())/1e9)
	})
}
