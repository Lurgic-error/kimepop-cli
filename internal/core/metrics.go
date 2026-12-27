package core

import (
	"database/sql"
	"fmt"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"net/http"
	"sync/atomic"
	"time"
)

type responseStatus struct {
	http.ResponseWriter
	code int
}

func (w *responseStatus) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *responseStatus) WriteHeader(code int) {
	if w.code == 0 && code >= 200 {
		w.code = code
	}
	w.ResponseWriter.WriteHeader(code)
}
func (w *responseStatus) Write(b []byte) (int, error) {
	if w.code == 0 {
		w.code = 200
	}
	return w.ResponseWriter.Write(b)
}

// Use a fixed set of status classes. Neither routes nor principal data
// become labels, even for requests to unknown endpoints.
func withMetrics(auth Auth, repo Repository, next http.Handler) http.Handler {
	var inflight atomic.Int64
	var elapsed atomic.Uint64
	var classes [5]atomic.Uint64
	var denied, limited atomic.Uint64
	limits := [...]float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}
	var counts [len(limits) + 1]atomic.Uint64
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/metrics" && (r.Method == "GET" || r.Method == "HEAD") {
			w.Header().Set("Cache-Control", "no-store")
			if _, err := actorFor(auth, r, "metrics:read"); err != nil {
				fail(w, err)
				return
			}
			w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
			fmt.Fprintln(w, "# TYPE kimepop_http_requests_total counter")
			if pool, ok := repo.(interface{ Stats() sql.DBStats }); ok {
				stats := pool.Stats()
				fmt.Fprintln(w, "kimepop_db_connections_max", stats.MaxOpenConnections)
				fmt.Fprintln(w, "kimepop_db_connections_open", stats.OpenConnections)
				fmt.Fprintln(w, "kimepop_db_connections_in_use", stats.InUse)
				fmt.Fprintln(w, "kimepop_db_connections_idle", stats.Idle)
				fmt.Fprintln(w, "kimepop_db_wait_total", stats.WaitCount)
				fmt.Fprintln(w, "kimepop_db_wait_seconds_total", stats.WaitDuration.Seconds())
			}
			if source, ok := repo.(interface{ QueryStats() app.QueryStats }); ok {
				stats := source.QueryStats()
				fmt.Fprintln(w, "kimepop_db_reads_total", stats.Reads)
				fmt.Fprintln(w, "kimepop_db_slow_reads_total", stats.Slow)
				fmt.Fprintln(w, "kimepop_db_repeated_reads_total", stats.Repeated)
				fmt.Fprintln(w, "kimepop_db_replica_transactions_total", stats.Replica)
				fmt.Fprintln(w, "kimepop_db_read_seconds_mean", stats.Elapsed.Seconds()/float64(max(1, stats.Reads)))
				fmt.Fprintln(w, "kimepop_db_read_seconds_total", stats.Elapsed.Seconds())
			}
			var n, failures uint64
			for i := range classes {
				v := classes[i].Load()
				n += v
				if i == 4 {
					failures = v
				}
				fmt.Fprintf(w, "kimepop_http_requests_total{class=\"%dxx\"} %d\n", i+1, v)
			}
			fmt.Fprintln(w, "# TYPE kimepop_http_in_flight gauge")
			fmt.Fprintln(w, "kimepop_http_in_flight", inflight.Load())
			fmt.Fprintln(w, "# TYPE kimepop_http_request_duration_seconds summary")
			fmt.Fprintln(w, "kimepop_http_request_duration_seconds_count", n)
			seconds := float64(elapsed.Load()) / 1e9
			fmt.Fprintln(w, "kimepop_http_request_duration_seconds_sum", seconds)
			fmt.Fprintln(w, "# TYPE kimepop_http_latency_seconds histogram")
			var cumulative uint64
			for i, upper := range limits {
				cumulative += counts[i].Load()
				fmt.Fprintf(w, "kimepop_http_latency_seconds_bucket{le=\"%g\"} %d\n", upper, cumulative)
			}
			cumulative += counts[len(limits)].Load()
			fmt.Fprintf(w, "kimepop_http_latency_seconds_bucket{le=\"+Inf\"} %d\n", cumulative)
			fmt.Fprintln(w, "kimepop_http_latency_seconds_count", cumulative)
			fmt.Fprintln(w, "kimepop_http_latency_seconds_sum", seconds)
			fmt.Fprintln(w, "kimepop_http_auth_failures_total", denied.Load())
			fmt.Fprintln(w, "kimepop_http_rate_limited_total", limited.Load())
			fmt.Fprintln(w, "kimepop_http_server_error_ratio", float64(failures)/float64(max(1, n)))
			return
		}
		start := time.Now()
		inflight.Add(1)
		status := &responseStatus{ResponseWriter: w}
		defer func() {
			inflight.Add(-1)
			duration := time.Since(start)
			elapsed.Add(uint64(duration))
			bucket := 0
			for bucket < len(limits) && duration.Seconds() > limits[bucket] {
				bucket++
			}
			counts[bucket].Add(1)
			switch status.code {
			case 401:
				denied.Add(1)
			case 429:
				limited.Add(1)
			}
			classes[min(4, max(0, status.code/100-1))].Add(1)
		}()
		next.ServeHTTP(status, r)
		if status.code == 0 {
			status.code = 200
		}
	})
}
