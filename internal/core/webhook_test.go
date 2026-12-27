package core

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestWebhookDelivery(t *testing.T) {
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil, store.WithScope("north", "billing"), store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	key := make([]byte, 32)
	rand.Read(key)
	hits := 0
	h, err := NewWebhookHandler(db, "north", "billing", "orders", key, func(tx app.Tx, m app.Message) error {
		hits++
		if m.Name != "ORDER_CREATED" {
			t.Fatal("wrong event")
		}
		if hits == 1 {
			return app.ErrConflict
		}
		return tx.Save("seen", m.EventID, 1, Record{"version": 1})
	})
	if err != nil {
		t.Fatal(err)
	}
	call := func(tenant string, age int64, tamper bool, code int) {
		t.Helper()
		raw := fmt.Sprintf(`{"eventId":"fixture","name":"ORDER_CREATED","tenantId":"%s","schemaVersion":1}`, tenant)
		stamp := fmt.Sprint(time.Now().Unix() - age)
		mac := hmac.New(sha256.New, key)
		fmt.Fprintf(mac, "%s\n%s\n%s\n%s", stamp, "orders", "/orders", raw)
		if tamper {
			raw += " "
		}
		r := httptest.NewRequest("POST", "/orders", strings.NewReader(raw))
		r.Header.Set("X-Webhook-Timestamp", stamp)
		r.Header.Set("X-Webhook-Signature", fmt.Sprintf("%x", mac.Sum(nil)))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatal(w.Code, code)
		}
	}
	call("north", 0, true, 401)
	call("north", 600, false, 401)
	call("north", -600, false, 401)
	call("south", 0, false, 403)
	call("north", 0, false, 503)
	call("north", 0, false, 204)
	call("north", 0, false, 204)
	if hits != 2 {
		t.Fatal("inbox retry or duplicate", hits)
	}
}
