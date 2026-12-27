package core

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type portalStore struct {
	Tx
	receipts map[string]Record
	job      jobs.State
	active   bool
	failure  error
	reads    int
}

func (s *portalStore) Transaction(_ context.Context, run func(Tx) error) error { return run(s) }
func (s *portalStore) Get(table, key string) (Record, error) {
	if table != portalReceipts {
		panic("unexpected receipt table")
	}
	if s.failure != nil {
		return nil, s.failure
	}
	if data, ok := s.receipts[key]; ok {
		return data, nil
	}
	return nil, ErrNotFound
}
func (s *portalStore) Save(table, key string, rev int, data Record) error {
	if table != portalReceipts || rev != 1 || s.receipts[key] != nil {
		return ErrConflict
	}
	s.receipts[key] = data
	return nil
}
func (s *portalStore) DeadlineStatus(context.Context, string) (jobs.State, bool, error) {
	s.reads++
	return s.job, s.active, s.failure
}

func scheduledRegister() Module {
	var m Module
	m.Key, m.ID, m.Path = "ticket", "ticketId", "/tickets"
	m.AuditTrail = true
	m.Portal = &schema.Portal{Version: 1, Timeline: true, Title: "Private queue", Columns: []string{"title"}, Commands: []string{"send"}}
	m.CustomActions = map[string]schema.Action{"send": {Path: "send", Method: "PATCH", From: schema.Strings{"draft"}, To: schema.Strings{"pending"}}}
	m.Fields = map[string]schema.Field{"title": {Type: "string", Required: true, WritePermission: "ticket:edit"}}
	m.Schedule = &schema.DeadlineSchedule{Version: 2}
	m.Routes = []schema.Route{
		{Method: "GET", Action: "list", Permission: "ticket:list", Path: m.Path},
		{Method: "GET", Action: "find", Permission: "ticket:find", Path: m.Path + "/{ticketId}"},
		{Method: "GET", Action: "auditHistory", Permission: "ticket:audit", Path: m.Path + "/{ticketId}/audit"},
		{Method: "POST", Action: "create", Permission: "ticket:create", Path: m.Path},
		{Method: "PATCH", Action: "send", Permission: "ticket:send", Path: m.Path + "/{ticketId}/send"},
		{Method: "PATCH", Action: "update", Permission: "ticket:edit", Path: m.Path + "/{ticketId}"},
	}
	return m
}

func portalCall(t *testing.T, h http.Handler, a Auth, user string, grants []string, path string, status int, attempts ...string) Record {
	t.Helper()
	method := "GET"
	if strings.HasPrefix(path, "/portal/check") {
		method = "POST"
	}
	r := httptest.NewRequest(method, path, nil)
	if user != "" {
		token, err := a.Tokens().Sign(Record{"userId": user}, grants)
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Authorization", "Bearer "+token)
	}
	for _, id := range attempts {
		r.Header.Add(attemptHeader, id)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%s: got %d want %d", path, w.Code, status)
	}
	if strings.Contains(w.Body.String(), "lease-private") {
		t.Fatal("private job data was returned")
	}
	var response Record
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	return response
}

func TestPortalScheduleProjection(t *testing.T) {
	a := Auth{Secret: []byte(rand.Text() + rand.Text())}
	m := scheduledRegister()
	s := &portalStore{}
	h := http.NewServeMux()
	mountPortal(h, s, []Module{{}, m}, a, "/api")
	for _, path := range []string{"/portal", "/portal/app.js", "/portal/app.css", "/portal/choices.css", "/portal/choices.mjs"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 200 || w.Body.Len() == 0 || strings.Contains(w.Body.String(), m.Portal.Title) || w.Header().Get("Cache-Control") != "no-store" || !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Fatal(path)
		}
	}
	const registers = "/portal/registers"
	portalCall(t, h, a, "", nil, registers, 401)
	portalCall(t, h, a, "worker", []string{"ticket:list"}, registers, 403)
	base := []string{"ticket:list", "ticket:find", "ticket:create"}
	read := portalCall(t, h, a, "worker", base, registers, 200)["data"].([]any)[0].(Record)
	if read["create"] != false || read["edit"] != false || read["timeline"] != false || read["deadlines"] != "" || len(read["commands"].([]any)) != 0 {
		t.Fatal("reader offered writable or privileged controls")
	}
	grants := append(base, "ticket:edit", "ticket:audit", "ticket:send", "ticket:deadlineHistory")
	full := portalCall(t, h, a, "worker", grants, registers, 200)["data"].([]any)[0].(Record)
	path := full["deadlines"].(string)
	if full["create"] != true || full["edit"] != true || full["timeline"] != true || !strings.HasSuffix(path, "-v2") || len(full["commands"].([]any)) != 1 {
		t.Fatal("missing granted controls")
	}
	portalCall(t, h, a, "", nil, path, 401)
	portalCall(t, h, a, "worker", base, path, 403)
	portalCall(t, h, a, "service:queue", grants, path, 403)
	portalCall(t, h, a, "worker", []string{"ticket:deadlineHistory"}, path, 403)
	portalCall(t, h, a, "worker", grants, path+"0", 403)
	if s.reads != 0 {
		t.Fatal("read schedule before authorization")
	}
	result := func() Record { return portalCall(t, h, a, "worker", grants, path, 200)["data"].(Record) }
	if result()["state"] != "inactive" {
		t.Fatal("inactive schedule")
	}
	s.active = true
	s.job = jobs.State{Spec: jobs.Spec{ID: strings.TrimPrefix(path, "/portal/deadlines/"), Kind: "other"}, Token: "lease-private", History: []jobs.Step{{Action: "started", Attempt: 1}}}
	portalCall(t, h, a, "worker", grants, path, 403)
	s.job.Kind = "deadlines"
	for _, state := range []string{"running", "waiting", "complete"} {
		s.job.Status = state
		row := result()
		if row["state"] != state || (row["until"] != nil) != (state == "running") || (row["next"] != nil) != (state == "waiting") || len(row["history"].([]any)) != 1 {
			t.Fatal(state)
		}
	}
	s.failure = errors.New("lease-private")
	portalCall(t, h, a, "worker", grants, path, 500)
	if deadlinePath(m, a, Record{"userId": "service:queue"}, grants) != "" {
		t.Fatal("service account offered human-only history")
	}
}

func TestPortalWriteResolution(t *testing.T) {
	a := Auth{Secret: []byte(rand.Text() + rand.Text())}
	m := scheduledRegister()
	s := &portalStore{receipts: map[string]Record{}}
	h := http.NewServeMux()
	mountPortal(h, s, []Module{m}, a, "")
	const check = "/portal/check"
	id := strings.Repeat("a", 32)
	grants := []string{"ticket:send"}
	portalCall(t, h, a, "", nil, check, 401, id)
	portalCall(t, h, a, "reader", []string{"ticket:list"}, check, 403, id)
	portalCall(t, h, a, "sender", grants, check+"?user=reader", 403, id)
	for _, ids := range [][]string{nil, {id, id}, {"malformed"}} {
		portalCall(t, h, a, "sender", grants, check, 403, ids...)
	}
	if len(s.receipts) != 0 {
		t.Fatal("unapproved lookup created a receipt")
	}
	r := httptest.NewRequest("PATCH", "/tickets/1/send", nil)
	actor := Record{"userId": "sender"}
	token, err := a.Tokens().Sign(actor, grants)
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Authorization", "Bearer "+token)
	caller := access{actor: actor, grants: grants}
	if _, err := bindPortalAttempt(r, a, caller, m, m.Routes[4]); err == nil {
		t.Fatal("missing attempt")
	}
	r.Header.Set(attemptHeader, id)
	if _, err := bindPortalAttempt(r, a, caller, m, m.Routes[1]); err == nil {
		t.Fatal("read bound to attempt")
	}
	bound, err := bindPortalAttempt(r, a, caller, m, m.Routes[4])
	if err != nil || bound.Context() == r.Context() {
		t.Fatal("write not journaled")
	}
	key, err := attemptKey(a, r, caller)
	if err != nil {
		t.Fatal(err)
	}
	journal := portalAttempt{key, m.Key}
	if journal.Check(s) != nil || journal.Stage(s, []Event{{Module: "other", Operation: "send"}}) != ErrConflict {
		t.Fatal("incorrect event matching")
	}
	if err := journal.Stage(s, []Event{{Module: m.Key, Operation: "send"}}); err != nil {
		t.Fatal(err)
	}
	journal.Committed()
	const lookup = "/portal/receipt"
	portalCall(t, h, a, "", nil, lookup, 401, id)
	portalCall(t, h, a, "reader", []string{"ticket:list"}, lookup, 403, id)
	portalCall(t, h, a, "sender", grants, lookup, 403, id, id)
	if portalCall(t, h, a, "sender", grants, lookup, 200, id)["data"] != "committed" ||
		portalCall(t, h, a, "second", grants, lookup, 200, id)["data"] != "unknown" || len(s.receipts) != 1 {
		t.Fatal("read-only recovery crossed users or closed an attempt")
	}
	for _, tc := range []struct{ user, want string }{{"sender", "committed"}, {"second", "closed"}, {"second", "closed"}, {"sender", "committed"}} {
		if portalCall(t, h, a, tc.user, grants, check, 200, id)["data"] != tc.want {
			t.Fatalf("incorrect outcome for %s", tc.user)
		}
	}
	if len(s.receipts) != 2 || journal.Check(s) != ErrConflict {
		t.Fatal("duplicate or missing receipt")
	}
	s.receipts[key]["result"] = "unknown"
	portalCall(t, h, a, "sender", grants, check, 409, id)
	s.failure = errors.New("lease-private")
	portalCall(t, h, a, "sender", grants, check, 500, id)
	if journal.Check(s) != s.failure {
		t.Fatal("lookup error suppressed")
	}
}
