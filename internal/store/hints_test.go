package store_test

import (
	"crypto/rand"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRecordActionsEndpoint(t *testing.T) {
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = db.Transaction(t.Context(), func(tx core.Tx) error {
		return tx.Save("ticket", "x", 1, core.Record{"ticketId": "x", "version": 1, "status": "draft", "title": "private"})
	}); err != nil {
		t.Fatal(err)
	}
	m := core.Module{Authorize: func(_ core.Record, action string, _ core.Record) bool { return action != "archive" }}
	m.Key = "ticket"
	m.ID = "ticketId"
	m.Path = "/api/v1/tickets"
	for _, op := range []string{"find", "update", "archive", "publish"} {
		r := schema.Route{Action: op, Path: m.Path + "/{ticketId}", Method: "GET", Permission: "ticket:" + op}
		if op != "find" {
			r.Method = "POST"
			r.Path += "/" + op
		}
		m.Routes = append(m.Routes, r)
	}
	m.CustomActions = map[string]schema.Action{"publish": {Target: "record", From: []string{"reviewed"}}}
	auth := core.Auth{Secret: []byte(rand.Text() + rand.Text())}
	request := func(code int, grants ...string) string {
		h := core.Handler(db, []core.Module{m}, auth, nil)
		r := httptest.NewRequest("GET", m.Path+"/x/available-actions", nil)
		if grants != nil {
			token, err := auth.Tokens().Sign(core.Record{"userId": "reader"}, grants)
			if err != nil {
				t.Fatal(err)
			}
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("got %d expected %d", w.Code, code)
		}
		if code == 200 && !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Error("cacheable permissions")
		}
		return w.Body.String()
	}
	t.Setenv("KIMEPOP_ACTION_HINTS", "false")
	request(404)
	t.Setenv("KIMEPOP_ACTION_HINTS", "true")
	request(401)
	request(403, "ticket:update")
	if strings.Contains(request(200, "ticket:find"), "update") {
		t.Error("unauthorized action")
	}
	body := request(200, "ticket:find", "ticket:update", "ticket:archive", "ticket:publish")
	if !strings.Contains(body, "update") || strings.Contains(body, "publish") || strings.Contains(body, "archive") || strings.Contains(body, "private") {
		t.Fatal(body)
	}
}
