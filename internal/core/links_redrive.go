package core

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"regexp"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

const linkRedrives = "_kp_link_redrives"

var (
	requestIdentifier = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$`)
	outboxIdentifier  = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

type redriveInput struct {
	RequestID  string `json:"requestId"`
	ID         string `json:"id"`
	DeliveryID string `json:"deliveryId"`
	Attempts   int    `json:"attempts"`
}

// Requeue exactly the retained message for the reviewed attempt count.
// The operator can never supply a body, destination, grant or replacement ID.
func (s *serviceLinks) redrive(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	token := os.Getenv("KIMEPOP_INTEGRATION_OPERATOR_TOKEN")
	if len(token) < 32 || token == os.Getenv("KIMEPOP_INTEGRATION_MONITOR_TOKEN") || len(r.Header.Values("Authorization")) != 1 || subtle.ConstantTimeCompare([]byte("Bearer "+token), []byte(r.Header.Get("Authorization"))) != 1 {
		send(w, 401, Record{"success": false, "message": "Operator authorization required"})
		return
	}
	var d redriveInput
	writing := r.Method == "POST"
	if writing {
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		body, err := io.ReadAll(io.LimitReader(r.Body, 4097))
		var keys Record
		if media != "application/json" || err != nil || len(body) > 4096 || schema.CheckJSON(body) != nil || json.Unmarshal(body, &keys) != nil || len(keys) != 4 || keys["id"] == nil || keys["deliveryId"] == nil || keys["attempts"] == nil || keys["requestId"] == nil || json.Unmarshal(body, &d) != nil || !outboxIdentifier.MatchString(d.DeliveryID) || d.Attempts < 1 || d.ID == "" {
			fail(w, bad("Choose one reviewed delivery"))
			return
		}
	} else {
		d.RequestID = r.PathValue("request")
	}
	if !requestIdentifier.MatchString(d.RequestID) || r.URL.RawQuery != "" {
		fail(w, bad("Check the operation ID"))
		return
	}
	var receipt Record
	err := s.repo.Transaction(r.Context(), func(tx Tx) error {
		row, err := tx.Get(linkRedrives, d.RequestID)
		if !writing || !errors.Is(err, ErrNotFound) {
			if err != nil {
				return err
			}
			if writing {
				var accepted redriveInput
				encoded, _ := json.Marshal(row)
				if json.Unmarshal(encoded, &accepted) != nil || accepted != d {
					return ErrConflict
				}
			}
			receipt = row
			return nil
		}
		link, ok := s.active[d.ID]
		if !ok {
			return ErrConflict
		}
		item, err := tx.Get(linkDead, d.DeliveryID)
		if errors.Is(err, ErrNotFound) {
			return ErrConflict
		}
		if err != nil {
			return err
		}
		task, err := linkTask(item)
		if err != nil || task.ID != d.DeliveryID || task.Link != d.ID || task.Attempts != d.Attempts || task.Binding != binding(link) {
			return ErrConflict
		}
		task.Next = 0
		task.FailedAt = ""
		task.CycleStart = task.Attempts
		task.Version = 1
		data, err := linkRecord(task)
		if err != nil {
			return err
		}
		if err = tx.Save(linkOutbox, task.ID, 1, data); err != nil {
			return err
		}
		if err = tx.Delete(linkDead, task.ID, 1); err != nil {
			return err
		}
		if err = s.metrics(tx, link, func(stats *linkStats) { stats.Dead--; stats.Pending++ }); err != nil {
			return err
		}
		receipt = Record{"requestId": d.RequestID, "id": d.ID, "deliveryId": d.DeliveryID, "attempts": d.Attempts, "status": "queued", "at": time.Now().UTC().Format(time.RFC3339Nano)}
		return tx.Save(linkRedrives, d.RequestID, 1, receipt)
	})
	if err != nil {
		fail(w, err)
		return
	}
	if writing {
		select {
		case s.wake <- struct{}{}:
		default:
		}
		send(w, 202, receipt)
		return
	}
	send(w, 200, receipt)
}
