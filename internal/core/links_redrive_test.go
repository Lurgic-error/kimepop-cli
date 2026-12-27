package core

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
)

func TestReviewedRedriveIsBoundToOneDeadDelivery(t *testing.T) {
	w, _ := breakerPair(t)
	operator, monitor := integration.RandomHex(32), integration.RandomHex(32)
	t.Setenv("KIMEPOP_INTEGRATION_OPERATOR_TOKEN", operator)
	t.Setenv("KIMEPOP_INTEGRATION_MONITOR_TOKEN", monitor)
	id := w.stage("invoice-1")
	w.finish(w.take(id), false)
	if got := w.stats(); got.Dead != 1 || got.Pending != 0 {
		t.Fatal("missing failed delivery")
	}
	const req = "12345678-0000-4000-8000-987654321000"
	input := redriveInput{RequestID: req, ID: w.link.ID, DeliveryID: id, Attempts: 1}
	call := func(method, token string, data any, want int) string {
		t.Helper()
		raw, err := json.Marshal(data)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(method, "/review", strings.NewReader(string(raw)))
		r.SetPathValue("request", req)
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		w.redrive(rec, r)
		body := rec.Body.String()
		if rec.Code != want || strings.Contains(body, "payload") || strings.Contains(body, "TEST") || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("got %d want %d", rec.Code, want)
		}
		return body
	}
	call("POST", monitor, input, 401)
	call("POST", operator, Record{"id": w.link.ID, "extra": "body"}, 400)
	stale := input
	stale.Attempts++
	call("POST", operator, stale, 409)
	wrong := input
	wrong.ID = "retired"
	call("POST", operator, wrong, 409)
	missing := input
	missing.DeliveryID = strings.Repeat("0", 64)
	call("POST", operator, missing, 409)
	if got := w.stats(); got.Dead != 1 || got.Pending != 0 {
		t.Fatal("invalid review changed queue")
	}
	first := call("POST", operator, input, 202)
	if !strings.Contains(first, "queued") || call("GET", operator, nil, 200) != first || call("POST", operator, input, 202) != first {
		t.Fatal("receipt not stable")
	}
	call("POST", operator, stale, 409)
	if got := w.stats(); got.Dead != 0 || got.Pending != 1 {
		t.Fatal("delivery lost or duplicated")
	}
	w.transaction(func(tx Tx) error {
		row, err := tx.Get(linkOutbox, id)
		if err != nil {
			return err
		}
		task, err := linkTask(row)
		if task.ID != id || task.Attempts != 1 || task.CycleStart != 1 || task.FailedAt != "" || task.Next != 0 || task.Binding != binding(w.link) {
			t.Fatal("redrive changed the binding or attempt history")
		}
		return err
	})
}
