package scaffold

import (
	"encoding/json"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestConditionalRequests(t *testing.T) {
	raw := `{"name":"case","requireVersion":true,"idempotencySeconds":3600,"fields":{"name":"string!"}}`
	s, err := parseSpec([]byte(raw), false)
	if err != nil {
		t.Fatal(err)
	}
	def, err := compile("case", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	mods := []core.Module{{Module: def, Validate: func(core.Record) error { return nil }, Authorize: func(_ core.Record, _ string, r core.Record) bool { return r["name"] != "private" }}}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := core.Handler(db, mods, core.Auth{Dev: true}, nil)
	base := "/api/v1/cases"
	call := func(method, path, body, header, value string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if header != "" {
			r.Header.Set(header, value)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	create := func(name string) *httptest.ResponseRecorder {
		return call("POST", base, `{"name":"`+name+`"}`, "Idempotency-Key", "sample-key")
	}
	first := create("first")
	var record struct{ Data core.Record }
	if first.Code != 201 || json.Unmarshal(first.Body.Bytes(), &record) != nil {
		t.Fatal(first.Code, first.Body.String())
	}
	var wait sync.WaitGroup
	for range 8 {
		wait.Go(func() {
			if next := create("first"); next.Code != 201 || next.Body.String() != first.Body.String() {
				t.Errorf("different replay %d", next.Code)
			}
		})
	}
	wait.Wait()
	if w := create("other"); w.Code != 409 {
		t.Fatal("reused key", w.Code)
	}
	var n int
	if err = db.QueryRow("SELECT count(*) FROM kp_audit").Scan(&n); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	id := record.Data["caseId"].(string)
	path := base + "/" + id
	etag := first.Header().Get("ETag")
	if etag == "" || call("GET", path, "", "", "").Header().Get("ETag") != etag {
		t.Fatal("missing or unstable ETag")
	}
	if w := call("GET", path, "", "If-None-Match", "W/"+etag); w.Code != 304 || w.Body.Len() != 0 {
		t.Fatal("conditional GET", w.Code)
	}
	for _, tc := range []struct {
		header, value string
		code          int
	}{{"", "", 428}, {"If-Match", `"wrong"`, 412}, {"If-Match", etag, 200}, {"If-Match", etag, 412}} {
		if w := call("PATCH", path, `{"name":"second"}`, tc.header, tc.value); w.Code != tc.code {
			t.Fatal(tc, w.Code, w.Body.String())
		}
	}
	if create("first").Code != 409 {
		t.Fatal("stale receipt replayed")
	}
	for _, tc := range []struct {
		version string
		code    int
	}{{"", 428}, {`,"version":1`, 409}, {`,"version":2`, 200}} {
		body := fmt.Sprintf(`[{"caseId":%q,"name":"third"%s}]`, id, tc.version)
		if w := call("PATCH", base+"/bulk", body, "", ""); w.Code != tc.code {
			t.Fatal("bulk version", w.Code, w.Body.String())
		}
	}
	if _, err = db.Exec("UPDATE kp_receipts SET expires=0"); err != nil {
		t.Fatal(err)
	}
	if create("next").Code != 201 {
		t.Fatal("expired key failed")
	}
}

func TestRecordCommandReplay(t *testing.T) {
	raw := `{"name":"case","fields":{"name":"string!"},"customActions":{"rename":{"method":"PATCH","path":"rename","event":"RENAMED","permission":"case:rename","replaySeconds":300,"input":{"label":"string!"},"set":{"name":"input.label"}}}}`
	spec, err := parseSpec([]byte(raw), false)
	if err != nil {
		t.Fatal(err)
	}
	def, err := compile("case", spec, nil)
	if err != nil {
		t.Fatal(err)
	}
	allowed := true
	mods := []core.Module{{Module: def, Apply: func(string, core.Record, core.Record, core.Record) error { return nil }, Validate: func(core.Record) error { return nil }, Authorize: func(_ core.Record, _ string, _ core.Record) bool { return allowed }}}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := core.Handler(db, mods, core.Auth{Dev: true}, nil)
	path := "/api/v1/cases"
	call := func(method, body, key, match string, status int) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if key != "" {
			r.Header.Set("Idempotency-Key", key)
		}
		if match != "" {
			r.Header.Set("If-Match", match)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s got %d want %d %s", method, key, w.Code, status, w.Body.String())
		}
		return w
	}
	created := call("POST", `{"name":"old"}`, "", "", 201)
	var record struct{ Data core.Record }
	if err := json.Unmarshal(created.Body.Bytes(), &record); err != nil {
		t.Fatal(err)
	}
	path += "/" + record.Data["caseId"].(string)
	tag := call("GET", "", "", "", 200).Header().Get("ETag")
	if tag == "" {
		t.Fatal("missing version")
	}
	path += "/rename"
	body := `{"label":"new"}`
	first := call("PATCH", body, "attempt", tag, 200)
	if !strings.Contains(first.Body.String(), `"name":"new"`) {
		t.Fatal("assignment missing")
	}
	if next := call("PATCH", body, "attempt", tag, 200); next.Body.String() != first.Body.String() {
		t.Fatal("response changed")
	}
	call("PATCH", `{"label":"other"}`, "attempt", tag, 409)
	call("PATCH", body, "stale", tag, 412)
	allowed = false
	call("PATCH", body, "attempt", tag, 403)
	allowed = true
	var audits, receipts int
	if err := db.QueryRow("SELECT count(*) FROM kp_audit").Scan(&audits); err != nil || audits != 2 {
		t.Fatal(audits, err)
	}
	if err := db.QueryRow("SELECT count(*) FROM kp_receipts").Scan(&receipts); err != nil || receipts != 1 {
		t.Fatal(receipts, err)
	}
	call("PATCH", `{"label":"next"}`, "stale", "", 200)
	call("PATCH", body, "attempt", tag, 409)
}
