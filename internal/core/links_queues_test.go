package core

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
)

func TestLinkDeliveryPages(t *testing.T) {
	w, _ := breakerPair(t)
	w.cfg = integration.Contracts{Service: "orders", Integrations: []integration.Link{w.link}}
	token := integration.RandomHex(32)
	t.Setenv("KIMEPOP_INTEGRATION_MONITOR_TOKEN", token)
	other := w.link
	other.Version++
	id := func(i int) string { return fmt.Sprintf("%064x", i) }
	w.transaction(func(tx Tx) error {
		for i := 1; i <= 104; i++ {
			task := queuedLink{ID: id(i), Link: w.link.ID, Binding: binding(w.link),
				Version: 1, Attempts: 2, LastStatus: 502, TraceID: integration.RandomHex(16),
				FailedAt: time.Now().UTC().Format(time.RFC3339Nano), Payload: Record{"code": "private-value"}}
			bucket := linkDead
			if i <= 32 {
				task.Binding = binding(other)
			}
			if i > 100 {
				bucket = linkOutbox
				task.FailedAt = ""
				switch i {
				case 101:
					task.Attempts = 0
				case 102:
					task.Lease = "private-lease"
					task.Next = 1900000000000
				case 103:
					task.Next = 1900000000000
				case 104:
					task.CycleStart = task.Attempts
				}
			}
			row, err := linkRecord(task)
			if err != nil {
				return err
			}
			if err := tx.Save(bucket, task.ID, 1, row); err != nil {
				return err
			}
		}
		return nil
	})
	type page struct {
		Service, Link, Queue, After, Next string
		Rows                              []struct {
			DeliveryID, State string
			Status            *int
		}
	}
	get := func(query, credential string, expected int) page {
		t.Helper()
		r := httptest.NewRequest("GET", "/_kimepop/integrations?"+query, nil)
		r.Header.Set("Authorization", "Bearer "+credential)
		res := httptest.NewRecorder()
		w.monitor(res, r)
		if res.Code != expected || res.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("status %d, want %d", res.Code, expected)
		}
		for _, private := range []string{"private-value", "private-lease", "payload", "binding", token} {
			if strings.Contains(res.Body.String(), private) {
				t.Fatal("delivery data was disclosed")
			}
		}
		var out page
		if expected == 200 && json.Unmarshal(res.Body.Bytes(), &out) != nil {
			t.Fatal("invalid queue response")
		}
		return out
	}
	base := "link=invoice&version=1&queue="
	get(base+"failed", integration.RandomHex(32), 401)
	p := get(base+"failed", token, 200)
	if p.Service != "orders" || p.Link != "invoice" || p.Queue != "failed" || p.After != "" || len(p.Rows) != 32 || p.Next != id(64) {
		t.Fatalf("first page returned %d scoped rows, want 32", len(p.Rows))
	}
	m := get(base+"failed&after="+p.Next, token, 200)
	n := get(base+"failed&after="+m.Next, token, 200)
	if m.Next != id(96) || n.Next != "" || len(m.Rows) != 32 || len(n.Rows) != 4 {
		t.Fatal("bad continuation")
	}
	for i, row := range append(append(p.Rows, m.Rows...), n.Rows...) {
		if row.DeliveryID != id(i+33) || row.State != "failed" || row.Status == nil || *row.Status != 502 {
			t.Fatalf("incorrect failed delivery at row %d", i)
		}
	}
	waiting := get(base+"pending", token, 200)
	if len(waiting.Rows) != 4 {
		t.Fatal("missing pending deliveries")
	}
	for i, state := range []string{"queued", "leased", "retry", "replay"} {
		if waiting.Rows[i].State != state || (waiting.Rows[i].Status != nil) != (state == "retry") {
			t.Fatalf("wrong status at %s", state)
		}
	}
	for _, suffix := range []string{"failed&queue=pending", "dead", "failed&after=", "failed&link=other", "failed&body=1"} {
		get(base+suffix, token, 400)
	}
	get(base+"pending&after="+p.Next, token, 409)
	get(base+"failed&after="+id(1), token, 409)
	get("link=invoice&version=2&queue=failed", token, 409)
	if check := get(base+"failed", token, 200); check.Next != p.Next || check.Rows[0].DeliveryID != p.Rows[0].DeliveryID {
		t.Fatal("a read displaced the queue")
	}
}

func TestAuditedDeliveryReceipts(t *testing.T) {
	w, _ := breakerPair(t)
	w.cfg.Service = "orders"
	token := integration.RandomHex(32)
	t.Setenv("KIMEPOP_INTEGRATION_MONITOR_TOKEN", token)
	page := func(cursor string, code int) (string, int) {
		t.Helper()
		r := httptest.NewRequest("GET", "/_kimepop/integrations?link=invoice&version=1&queue=confirmed"+cursor, nil)
		r.Header.Set("Authorization", "Bearer "+token)
		res := httptest.NewRecorder()
		w.monitor(res, r)
		if res.Code != code {
			t.Fatalf("got %d want %d", res.Code, code)
		}
		var result struct {
			Next string
			Rows []Record
		}
		if code == 200 {
			if err := json.Unmarshal(res.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			for _, row := range result.Rows {
				if row["state"] != "confirmed" || row["status"] != float64(201) || row["eventGroup"] == nil || len(row) != 7 {
					t.Fatal("incomplete or excessive audit row")
				}
			}
		}
		return result.Next, len(result.Rows)
	}
	page("", 409)
	l := w.link
	l.AuditReceipts = true
	w = w.worker(l)
	w.cfg.Service = "orders"
	for i := 0; i < 33; i++ {
		task := w.take(w.stage(fmt.Sprint(i)))
		w.finish(task, true)
		w.transaction(func(tx Tx) error {
			row, err := tx.Get(linkConfirmed, task.ID)
			if err != nil {
				return err
			}
			for _, name := range []string{"lease", "payload", "code", "reference"} {
				if _, ok := row[name]; ok {
					t.Fatal("unexpected private field")
				}
			}
			return nil
		})
	}
	w.finish(w.take(w.stage("unconfirmed")), false)
	next, n := page("", 200)
	if n != 32 || next == "" {
		t.Fatal("first page")
	}
	if end, remaining := page("&after="+next, 200); end != "" || remaining != 1 {
		t.Fatal("incomplete receipt history")
	}
	l.Version++
	w = w.worker(l)
	w.cfg.Service = "orders"
	page("", 409)
}
