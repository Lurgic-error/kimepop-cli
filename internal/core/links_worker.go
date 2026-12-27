package core

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
)

// The lease, attempt and breaker survive process restarts. A crashed worker
// can lose its acknowledgement, never its original idempotency key.
type queuedLink struct {
	Effect      string `json:"effect,omitempty"`
	Stream      string `json:"stream,omitempty"`
	Sequence    int    `json:"sequence,omitempty"`
	ID          string `json:"id"`
	Link        string `json:"link"`
	Binding     string `json:"binding"`
	TraceID     string `json:"traceId"`
	EventGroup  string `json:"eventGroup,omitempty"`
	Payload     Record `json:"payload"`
	Version     int    `json:"version"`
	Attempts    int    `json:"attempts"`
	Next        int64  `json:"next"`
	Lease       string `json:"lease"`
	LastStatus  int    `json:"lastStatus"`
	FailedAt    string `json:"failedAt,omitempty"`
	ConfirmedAt string `json:"confirmedAt,omitempty"`
	CycleStart  int    `json:"cycleStart"`
	generation  int    // local to this claim, never reused after a worker restart
}

type linkTrace struct {
	ID           string `json:"id"`
	TraceID      string `json:"traceId"`
	SpanID       string `json:"spanId"`
	ParentSpanID string `json:"parentSpanId,omitempty"`
	EventGroup   string `json:"eventGroup,omitempty"`
	Operation    string `json:"operation"`
	Status       int    `json:"status"`
	DurationMS   int64  `json:"durationMs"`
	Attempt      int    `json:"attempt"`
	At           string `json:"at"`
}

type linkStats struct {
	Version                                                                int `json:"version"`
	Pending, Sent, Received, Succeeded, Retried, Failed, Dead, Consecutive int
	OpenUntil                                                              int64
	Generation                                                             int
	Trial                                                                  bool
	Trace                                                                  linkTrace
	History                                                                []linkTrace
	recounted                                                              bool
}

func (m linkStats) summary(l integration.Link, now int64) Record {
	state := "closed"
	if m.OpenUntil > now && !m.Trial {
		state = "open"
	} else if m.OpenUntil > 0 {
		state = "half-open"
	}
	return Record{"id": l.ID, "version": l.Version, "enabled": l.Enabled, "sent": m.Sent, "received": m.Received, "succeeded": m.Succeeded, "retried": m.Retried,
		"failed": m.Failed, "dead": m.Dead, "pending": m.Pending, "breaker": state, "lastStatus": m.Trace.Status, "latencyMs": m.Trace.DurationMS}
}

func monitorAuthorized(r *http.Request) bool {
	token := os.Getenv("KIMEPOP_INTEGRATION_MONITOR_TOKEN")
	return len(token) >= 32 && len(r.Header.Values("Authorization")) == 1 && subtle.ConstantTimeCompare([]byte("Bearer "+token), []byte(r.Header.Get("Authorization"))) == 1
}

func readLinkStats(tx Tx, l integration.Link) (linkStats, error) {
	stats := linkStats{}
	key := binding(l)
	row, err := tx.Get(linkMetrics, key)
	if errors.Is(err, ErrNotFound) {
		// Old rows aggregated all versions of one ID. Leave the unscoped
		// history intact and recover only work with this exact binding.
		if _, err := tx.Get(linkMetrics, linkDigest(l.ID)); errors.Is(err, ErrNotFound) {
			return stats, nil
		} else if err != nil {
			return stats, err
		}
		for _, bucket := range []string{linkOutbox, linkDead} {
			if err := tx.Visit(bucket, Query{}, func(row Record) bool {
				if row["link"] == l.ID && row["binding"] == key {
					if bucket == linkOutbox {
						stats.Pending++
					} else {
						stats.Dead++
					}
				}
				return true
			}); err != nil {
				return stats, err
			}
		}
		stats.recounted = true
		return stats, nil
	}
	if err != nil {
		return stats, err
	}
	data, err := json.Marshal(row)
	if err != nil {
		return stats, err
	}
	err = json.Unmarshal(data, &stats)
	return stats, err
}

func (s *serviceLinks) metrics(tx Tx, l integration.Link, change func(*linkStats)) error {
	stats, err := readLinkStats(tx, l)
	if err != nil {
		return err
	}
	before, pending, dead := stats.Trace, stats.Pending, stats.Dead
	change(&stats)
	if stats.recounted {
		// The first post-upgrade read already sees the queue mutation
		// in this transaction. Do not count that delivery a second time.
		stats.Pending, stats.Dead = pending, dead
	}
	if before != stats.Trace {
		stats.History = append(stats.History, stats.Trace)
		if len(stats.History) > 12 {
			stats.History = stats.History[len(stats.History)-12:]
		}
	}
	stats.Version++
	data, err := linkRecord(stats)
	if err != nil {
		return err
	}
	return tx.Save(linkMetrics, binding(l), stats.Version, data)
}

func linkTask(row Record) (queuedLink, error) {
	var task queuedLink
	data, err := json.Marshal(row)
	if err != nil {
		return task, err
	}
	err = json.Unmarshal(data, &task)
	return task, err
}

func (s *serviceLinks) claim(ctx context.Context, first string) (queuedLink, error) {
	var active queuedLink
	err := s.repo.Transaction(ctx, func(tx Tx) error {
		active = queuedLink{}
		now := time.Now().UnixMilli()
		var scanErr error
		// Select at most one candidate per contract. Do not issue a second
		// query while a streaming cursor on the same connection is open.
		var candidates []queuedLink
		found := map[string]bool{}
		query := Query{}
		ordered := false
		for _, link := range s.active {
			ordered = ordered || link.Ordered
		}
		if first != "" && !ordered {
			query.IDs = []string{first}
		}
		// The storage order is unrelated to sequence. Retain only the key
		// of each stream head, even when it is leased or in backoff.
		type head struct {
			id, link string
			sequence int
		}
		heads := make(map[string]head)
		var streams []string
		err := tx.Visit(linkOutbox, query, func(row Record) bool {
			task, err := linkTask(row)
			if err != nil {
				scanErr = err
				return false
			}
			l, ok := s.active[task.Link]
			ready := first == "" && task.Next <= now || task.ID == first && task.Attempts == 0
			if ok && l.Ordered && task.Binding == binding(l) {
				old, exists := heads[task.Stream]
				if !exists {
					streams = append(streams, task.Stream)
				}
				if !exists || task.Sequence < old.sequence {
					var id string
					if ready {
						id = task.ID
					}
					heads[task.Stream] = head{id, task.Link, task.Sequence}
				}
				return true
			}
			if ok && !found[task.Link] && ready && task.Binding == binding(l) {
				candidates = append(candidates, task)
				found[task.Link] = true
			}
			return len(found) < len(s.active)
		})
		if err != nil {
			return err
		}
		if scanErr != nil {
			return scanErr
		}
		if len(heads) > 0 {
			// Until an earlier failure is redriven, a later message would
			// only consume retries and trip the whole contract's breaker.
			err = tx.Visit(linkDead, Query{}, func(row Record) bool {
				task, e := linkTask(row)
				if e != nil {
					scanErr = e
					return false
				}
				if h, ok := heads[task.Stream]; ok && task.Sequence < h.sequence {
					delete(heads, task.Stream)
				}
				return len(heads) > 0
			})
			if err != nil {
				return err
			}
			if scanErr != nil {
				return scanErr
			}
			for _, stream := range streams {
				h := heads[stream]
				if h.id == "" || found[h.link] {
					continue
				}
				row, err := tx.Get(linkOutbox, h.id)
				if err != nil {
					return err
				}
				task, err := linkTask(row)
				if err != nil {
					return err
				}
				candidates = append(candidates, task)
				found[task.Link] = true
			}
		}
		for _, task := range candidates {
			l := s.active[task.Link]
			stats, err := readLinkStats(tx, l)
			if err != nil {
				return err
			}
			if stats.OpenUntil > now {
				continue
			}
			task.Version++
			task.Attempts++
			task.Lease = integration.RandomHex(16)
			task.Next = now + int64(l.TimeoutMS) + 30000
			row, err := linkRecord(task)
			if err != nil {
				return err
			}
			if err = tx.Save(linkOutbox, task.ID, task.Version, row); err != nil {
				return err
			}
			active = task
			return s.metrics(tx, l, func(stats *linkStats) {
				stats.Sent++
				if task.Attempts > 1 {
					stats.Retried++
				}
				if stats.OpenUntil > 0 {
					stats.Generation++
					stats.Trial = true
					stats.OpenUntil = task.Next
				}
				active.generation = stats.Generation
			})
		}
		return nil
	})
	return active, err
}

func (s *serviceLinks) settle(ctx context.Context, task queuedLink, result integration.DeliveryResult, success bool, elapsed time.Duration) error {
	l := s.active[task.Link]
	return s.repo.Transaction(ctx, func(tx Tx) error {
		row, err := tx.Get(linkOutbox, task.ID)
		if err != nil {
			return err
		}
		if row["lease"] != task.Lease {
			return ErrConflict
		}
		now := time.Now().UTC()
		dead := !success && (!result.Retryable || task.Attempts-task.CycleStart > l.Retries)
		task.LastStatus = result.Status
		task.Lease = ""
		if success || dead {
			revision := task.Version
			if success && task.Effect != "" {
				if err := settleEffect(tx, l, task); err != nil {
					return err
				}
			}
			if success && l.AuditReceipts {
				// No payload, record ID, credential or lease in the durable receipt.
				receipt := Record{"id": task.ID, "link": task.Link, "binding": task.Binding, "traceId": task.TraceID, "eventGroup": task.EventGroup, "attempts": task.Attempts, "lastStatus": task.LastStatus, "confirmedAt": now.Format(time.RFC3339Nano)}
				if err := tx.Save(linkConfirmed, task.ID, 1, receipt); err != nil {
					return err
				}
			}
			if dead {
				task.FailedAt = now.Format(time.RFC3339Nano)
				task.Version = 1
				item, err := linkRecord(task)
				if err != nil {
					return err
				}
				if err = tx.Save(linkDead, task.ID, 1, item); err != nil {
					return err
				}
			}
			if err := tx.Delete(linkOutbox, task.ID, revision); err != nil {
				return err
			}
		} else {
			task.Next = now.UnixMilli() + min(int64(l.BackoffMS)<<min(10, task.Attempts-task.CycleStart-1), 60000)
			task.Version++
			data, err := linkRecord(task)
			if err != nil {
				return err
			}
			if err = tx.Save(linkOutbox, task.ID, task.Version, data); err != nil {
				return err
			}
		}
		return s.metrics(tx, l, func(stats *linkStats) {
			stats.Trace = linkTrace{
				ID: l.ID, TraceID: task.TraceID, SpanID: result.SpanID, EventGroup: task.EventGroup,
				Operation: l.Protocol, Status: result.Status, DurationMS: elapsed.Milliseconds(),
				Attempt: task.Attempts, At: now.Format(time.RFC3339Nano),
			}
			if success {
				stats.Succeeded++
				stats.Pending--
			} else {
				stats.Failed++
				if dead {
					stats.Dead++
					stats.Pending--
				}
			}
			// Earlier requests still contribute their actual outcomes, but
			// cannot release a later trial or reopen a recovered circuit.
			if task.generation != stats.Generation {
				return
			}
			if success {
				stats.Consecutive = 0
				stats.OpenUntil = 0
				stats.Trial = false
				return
			}
			stats.Consecutive++
			if stats.Trial || stats.Consecutive >= l.BreakerThreshold {
				stats.Generation++
				stats.Trial = false
				stats.OpenUntil = now.UnixMilli() + int64(l.CooldownMS)
			}
		})
	})
}

func (s *serviceLinks) deliver(first string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	task, err := s.claim(ctx, first)
	cancel()
	if err != nil || task.ID == "" {
		return ""
	}
	start := time.Now()
	l := s.active[task.Link]
	result, requestErr := integration.DispatchSequence(context.Background(), l, task.ID, task.TraceID, task.Payload, task.Stream, task.Sequence)
	ctx, cancel = context.WithTimeout(context.Background(), 10*time.Second)
	err = s.settle(ctx, task, result, requestErr == nil, time.Since(start))
	cancel()
	if err != nil {
		return ""
	}
	if requestErr == nil {
		return "confirmed"
	}
	if !result.Retryable || task.Attempts-task.CycleStart > l.Retries {
		return "failed"
	}
	return "queued"
}

// Wait briefly for the ordinary single REST request. A slow peer cannot
// hold up the local response indefinitely or change a committed outcome.
func (s *serviceLinks) immediate(id string) string {
	done := make(chan string, 1)
	s.inflight.Add(1)
	go func() { defer s.inflight.Done(); done <- s.deliver(id) }()
	select {
	case status := <-done:
		if status != "" {
			return status
		}
	case <-time.After(3 * time.Second):
	}
	return "queued"
}

type linkedHandler struct {
	http.Handler
	links *serviceLinks
}

func (s *serviceLinks) startWorker(h http.Handler) http.Handler {
	if s == nil || len(s.active) == 0 {
		return h
	}
	s.stop = make(chan struct{})
	s.done = make(chan struct{})
	go s.worker()
	return linkedHandler{h, s}
}

// LinkShutdown captures the worker before optional HTTP wrappers are added.
// Call it after HTTP shutdown, when no new immediate requests can start.
func LinkShutdown(h http.Handler) func(context.Context) error {
	linked, ok := h.(linkedHandler)
	if !ok {
		return func(context.Context) error { return nil }
	}
	s := linked.links
	return func(ctx context.Context) error {
		s.once.Do(func() { close(s.stop) })
		select {
		case <-s.done:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func (s *serviceLinks) worker() {
	defer close(s.done)
	defer s.inflight.Wait()
	timer := time.NewTicker(time.Second)
	defer timer.Stop()
	for {
		select {
		case <-timer.C:
		case <-s.wake:
		case <-s.stop:
			return
		}
		for range 32 {
			select {
			case <-s.stop:
				return
			default:
			}
			if s.deliver("") == "" {
				break
			}
		}
	}
}
