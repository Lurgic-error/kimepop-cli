package core

import (
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"time"
)

const deliveryPageSize = 32
const linkConfirmed = "_kp_link_confirmed"

var queueTraceID = regexp.MustCompile(`^[a-f0-9]{32}$`)
var errQueueData = errors.New("invalid delivery metadata")

// Only the authenticated monitor calls this handler. The cursor must still
// be a member of the requested queue and contract when the page is read.
func (s *serviceLinks) deliveryPage(w http.ResponseWriter, r *http.Request) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	id, queue, after := q.Get("link"), q.Get("queue"), q.Get("after")
	version, versionErr := strconv.Atoi(q.Get("version"))
	if err != nil || versionErr != nil || version < 1 || strconv.Itoa(version) != q.Get("version") ||
		id == "" || (queue != "failed" && queue != "pending" && queue != "confirmed") || len(q["link"]) != 1 ||
		len(q["version"]) != 1 || len(q["queue"]) != 1 || len(q) != 3+len(q["after"]) ||
		len(q["after"]) > 1 || (q.Has("after") && !outboxIdentifier.MatchString(after)) {
		send(w, 400, Record{"success": false, "message": "Choose one queue and integration"})
		return
	}
	link, ok := s.active[id]
	if !ok || !link.Enabled || link.Source != s.cfg.Service || link.Version != version || queue == "confirmed" && !link.AuditReceipts {
		send(w, 409, Record{"success": false, "message": "Check the current delivery contract"})
		return
	}
	bucket := linkDead
	if queue == "pending" {
		bucket = linkOutbox
	} else if queue == "confirmed" {
		bucket = linkConfirmed
	}
	key := binding(link)
	rows := make([]Record, 0, deliveryPageSize)
	var next string
	err = s.repo.Transaction(r.Context(), func(tx Tx) error {
		rows, next = rows[:0], ""
		if after != "" {
			cursor, err := tx.Get(bucket, after)
			if err != nil && !errors.Is(err, ErrNotFound) {
				return err
			}
			if cursor["id"] != after || cursor["binding"] != key || cursor["link"] != id {
				return ErrConflict
			}
		}
		var invalid error
		previous := after
		filter := Query{AfterID: after, Equal: map[string]string{"link": id, "binding": key}}
		err := tx.Visit(bucket, filter, func(row Record) bool {
			task, err := linkTask(row)
			if err != nil || task.Link != id || task.Binding != key || task.ID <= previous || !outboxIdentifier.MatchString(task.ID) {
				invalid = errQueueData
				return false
			}
			if len(rows) == deliveryPageSize {
				next = previous
				return false
			}
			item := deliveryMetadata(task, queue)
			if item == nil {
				invalid = errQueueData
				return false
			}
			rows = append(rows, item)
			previous = task.ID
			return true
		})
		if err != nil {
			return err
		}
		return invalid
	})
	if errors.Is(err, ErrConflict) {
		send(w, 409, Record{"success": false, "message": "Refresh the delivery queue"})
		return
	}
	if err != nil {
		send(w, 503, Record{"success": false, "message": "Delivery queue unavailable"})
		return
	}
	send(w, 200, Record{"service": s.cfg.Service, "link": id, "version": version, "queue": queue,
		"after": after, "next": next, "rows": rows, "observedAt": time.Now().UTC().Format(time.RFC3339Nano)})
}

// A claimed task has no confirmed result for that attempt. Never present
// stale HTTP evidence or expose the payload, lease value or target settings.
func deliveryMetadata(task queuedLink, queue string) Record {
	if task.Attempts < 0 || task.CycleStart < 0 || task.CycleStart > task.Attempts ||
		(task.TraceID != "" && !queueTraceID.MatchString(task.TraceID)) {
		return nil
	}
	row := Record{"deliveryId": task.ID, "traceId": task.TraceID, "attempts": task.Attempts, "status": nil, "at": nil}
	if queue == "confirmed" {
		at, err := time.Parse(time.RFC3339Nano, task.ConfirmedAt)
		if err != nil || task.Attempts < 1 || task.TraceID == "" || !queueTraceID.MatchString(task.EventGroup) || task.LastStatus < 200 || task.LastStatus >= 300 {
			return nil
		}
		row["state"], row["at"], row["status"], row["eventGroup"] = "confirmed", at.UTC().Format(time.RFC3339Nano), task.LastStatus, task.EventGroup
		return row
	}
	if queue == "failed" {
		failed, err := time.Parse(time.RFC3339Nano, task.FailedAt)
		if err != nil || task.Lease != "" || task.Attempts <= task.CycleStart {
			return nil
		}
		row["state"], row["at"] = "failed", failed.UTC().Format(time.RFC3339Nano)
	} else {
		if task.FailedAt != "" || task.Next < 0 || task.Next > 253402300799999 {
			return nil
		}
		if task.Next > 0 {
			row["at"] = time.UnixMilli(task.Next).UTC().Format(time.RFC3339Nano)
		}
		switch {
		case task.Lease != "":
			if task.Next == 0 || task.Attempts <= task.CycleStart {
				return nil
			}
			row["state"] = "leased"
		case task.Attempts == 0:
			row["state"] = "queued"
		case task.Attempts == task.CycleStart:
			row["state"] = "replay"
		default:
			if task.Next == 0 {
				return nil
			}
			row["state"] = "retry"
		}
	}
	if row["state"] == "failed" || row["state"] == "retry" {
		if task.LastStatus != 0 && (task.LastStatus < 100 || task.LastStatus > 599) {
			return nil
		}
		row["status"] = task.LastStatus
	}
	return row
}
