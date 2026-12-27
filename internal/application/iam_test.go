package application_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

type record = app.Record
type account struct {
	db       *store.DB
	api      app.Service
	auth     app.Auth
	password string
	now      time.Time
	events   []app.Event
}

func newAccount(t *testing.T) *account {
	t.Helper()
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	a := &account{db: db, password: rand.Text(), now: time.Now().UTC(), auth: app.Auth{Secret: []byte(rand.Text() + rand.Text()), ActorFields: []string{"employeeId", "office"}}}
	hash, err := identity.Hash(a.password)
	if err != nil {
		t.Fatal(err)
	}
	err = db.Transaction(t.Context(), func(tx app.Tx) error {
		for name, grants := range map[string]any{"reviewer": []any{"asset:read", "doc:*"}, "operator": []any{"asset:update", "asset:read"}, "broken": []any{"*", false}} {
			if err := tx.Save("roles", name, 1, record{"name": name, "isArchived": false, "permissions": grants, "version": 1}); err != nil {
				return err
			}
		}
		return tx.Save("users", "u", 1, record{"userId": "u", "email": "user@example.org", "roles": []string{"missing", "operator", "reviewer", "broken"}, "directPermissions": []string{"doc:*", "user:read"}, "office": "HQ", "employeeId": "E1", "status": "active", "isArchived": false, "version": 1, "passwordHash": hash, "_id": "driver", "__v": 0})
	})
	if err != nil {
		t.Fatal(err)
	}
	a.api = a.service(db)
	return a
}

func (a *account) service(repo app.Repository) app.Service {
	m := app.Module{OnEvent: func(e app.Event) { a.events = append(a.events, e) }}
	m.Key = "users"
	m.IAM = true
	return app.New(repo, []app.Module{m}, a.auth)
}
func (a *account) call(t *testing.T, op string, input, actor record, want string) record {
	t.Helper()
	result, err := a.api.Authenticate(app.WithCorrelationID(t.Context(), "trace"), app.AuthRequest{Operation: op, Input: input, Actor: actor, Now: a.now, IP: "192.0.2.1", Agent: "test"})
	var p app.Problem
	if want != "" && (!errors.As(err, &p) || p.Code != want) || want == "" && err != nil {
		t.Fatalf("%s got %v want %s", op, err, want)
	}
	return result
}
func (a *account) login(t *testing.T) record {
	t.Helper()
	return a.call(t, "login", record{"email": " User@example.org ", "password": a.password}, nil, "")
}
func (a *account) update(t *testing.T, action func(record)) {
	t.Helper()
	err := a.db.Transaction(t.Context(), func(tx app.Tx) error {
		u, e := tx.Get("users", "u")
		if e != nil {
			return e
		}
		action(u)
		n := int(u["version"].(float64)) + 1
		u["version"] = n
		return tx.Save("users", "u", n, u)
	})
	if err != nil {
		t.Fatal(err)
	}
}

const denied = "AUTHENTICATION_ERROR"

func TestNodeLoginAndRotation(t *testing.T) {
	a := newAccount(t)
	login := a.login(t)
	token := record{"refreshToken": login["refreshToken"]}
	fresh := a.call(t, "refresh", token, nil, "")
	for _, resp := range []record{login, fresh} {
		user := resp["user"].(record)
		for _, k := range []string{"_id", "__v", "passwordHash", "password"} {
			if _, ok := user[k]; ok {
				t.Errorf("exposed %s", k)
			}
		}
		claims, grants, err := a.auth.Tokens().Verify(resp["accessToken"].(string))
		if err != nil || claims["employeeId"] != "E1" || claims["office"] != "HQ" {
			t.Error("lost actor")
		}
		if !slices.Equal(grants, []string{"asset:read", "asset:update", "doc:*", "user:read"}) {
			t.Error("permission union accepts malformed role or lost grants")
		}
	}
	if err := a.db.Transaction(t.Context(), func(tx app.Tx) error {
		families := map[any]bool{}
		seen := map[string]bool{}
		err := tx.Visit("sessions", app.Query{}, func(session record) bool {
			expiry, e := time.Parse(time.RFC3339Nano, session["expiresAt"].(string))
			digest := session["refreshTokenHash"].(string)
			seen[digest] = true
			families[session["familyId"]] = true
			if _, leaked := session["refreshToken"]; leaked || session["familyId"] == nil || e != nil || expiry.Sub(a.now) != 30*24*time.Hour {
				t.Error("invalid persisted session")
			}
			if (digest == identity.Digest(login["refreshToken"].(string))) != (session["revokedAt"] != nil) {
				t.Error("wrong session revoked")
			}
			return true
		})
		if len(families) != 1 || len(seen) != 2 || !seen[identity.Digest(login["refreshToken"].(string))] || !seen[identity.Digest(fresh["refreshToken"].(string))] {
			t.Error("session family or digest mismatch")
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if login["refreshToken"] == fresh["refreshToken"] {
		t.Fatal("no rotation")
	}
	a.call(t, "refresh", token, nil, denied)
	a.call(t, "refresh", record{"refreshToken": fresh["refreshToken"]}, nil, denied)
	if len(a.events) < 3 {
		t.Fatal("missing audit")
	}
	for i, name := range []string{"LOGIN_SUCCEEDED", "REFRESHED", "SESSION_REUSE_DETECTED"} {
		e := a.events[i]
		if e.EventName != "IAM_AUTH_"+name || e.CorrelationID != "trace" || e.Entity["userId"] != "u" || e.Metadata["ipAddress"] != "192.0.2.1" || e.Metadata["userAgent"] != "test" || i > 0 && e.Metadata["familyId"] == nil {
			t.Errorf("incomplete audit for %s", name)
		}
		b, _ := json.Marshal(e)
		if strings.Contains(string(b), "password") || strings.Contains(string(b), login["refreshToken"].(string)) {
			t.Error("sensitive event data")
		}
	}
}
func TestNodeInactiveAndExpired(t *testing.T) {
	for _, state := range []string{"archived", "suspended", "missing", "expired"} {
		t.Run(state, func(t *testing.T) {
			a := newAccount(t)
			token := record{"refreshToken": a.login(t)["refreshToken"]}
			switch state {
			case "archived":
				a.update(t, func(u record) { u["isArchived"] = true })
			case "suspended":
				a.update(t, func(u record) { u["status"] = "suspended" })
			case "missing":
				if err := a.db.Transaction(t.Context(), func(tx app.Tx) error { return tx.Delete("users", "u", 2) }); err != nil {
					t.Fatal(err)
				}
			case "expired":
				a.now = a.now.Add(31 * 24 * time.Hour)
			}
			a.call(t, "refresh", token, nil, denied)
			if state != "expired" {
				var count int
				if err := a.db.QueryRow("SELECT count(*) FROM kp_records WHERE module='sessions' AND data ->> 'revokedReason'='account-inactive'").Scan(&count); err != nil || count != 1 {
					t.Error("inactive family still live")
				}
			}
		})
	}
}

func TestNodeFailedLogins(t *testing.T) {
	a := newAccount(t)
	a.call(t, "login", record{"email": " Nobody@Example.org ", "password": rand.Text()}, nil, denied)
	e := a.events[0]
	if e.Entity["userId"] != "nobody@example.org" || e.Metadata["email"] != "nobody@example.org" || e.Actor != nil {
		t.Error("unknown email target")
	}
	for i := 1; i <= 5; i++ {
		a.call(t, "login", record{"email": "user@example.org", "password": rand.Text()}, nil, denied)
		e := a.events[i]
		if e.Reason != "wrong-password" || e.Entity["userId"] != "u" || e.Metadata["attempts"] != float64(i) {
			t.Errorf("bad failed login %d", i)
		}
	}
	a.call(t, "login", record{"email": "user@example.org", "password": a.password}, nil, denied)
	a.update(t, func(u record) {
		until, e := time.Parse(time.RFC3339Nano, u["lockedUntil"].(string))
		if e != nil || !until.After(a.now) || u["lastLoginAt"] != nil {
			t.Error("invalid lock duration or successful login recorded")
		}
	})
	if a.events[6].Reason != "locked" {
		t.Error("missing lock reason")
	}
	a.now = a.now.Add(16 * time.Minute)
	a.login(t)
	a.update(t, func(u record) {
		if u["failedLoginAttempts"] != float64(0) || u["lockedUntil"] != nil || u["lastLoginAt"] != a.now.Format(time.RFC3339Nano) {
			t.Error("counter not cleared")
		}
	})
}
func TestNodeLogout(t *testing.T) {
	a := newAccount(t)
	a.call(t, "logout", nil, record{"userId": "u"}, "")
	a.call(t, "logout", record{"refreshToken": "unknown"}, record{"userId": "u"}, "")
	token := record{"refreshToken": a.login(t)["refreshToken"]}
	a.call(t, "logout", token, record{"userId": "other"}, "")
	next := a.call(t, "refresh", token, nil, "")
	token = record{"refreshToken": next["refreshToken"]}
	a.call(t, "logout", token, nil, "")
	e := a.events[len(a.events)-1]
	if e.EventName != "IAM_AUTH_LOGGED_OUT" || e.Entity["userId"] != "u" || e.Metadata["familyId"] == nil || e.Metadata["userAgent"] != "test" {
		t.Error("missing logout audit")
	}
	a.call(t, "refresh", token, nil, denied)
}

// Inject an unavailable session store while keeping real account writes,
// transaction boundaries and durable audits.
type unavailableSessions struct{ app.Repository }
type brokenSessionTx struct{ app.Tx }

func (r unavailableSessions) Transaction(ctx context.Context, fn func(app.Tx) error) error {
	return r.Repository.Transaction(ctx, func(tx app.Tx) error { return fn(brokenSessionTx{tx}) })
}
func (tx brokenSessionTx) Visit(key string, q app.Query, yield func(record) bool) error {
	if key == "sessions" {
		return errors.New("unavailable")
	}
	return tx.Tx.Visit(key, q, yield)
}
func TestNodeChangePassword(t *testing.T) {
	a := newAccount(t)
	actor := record{"userId": "u", "email": "stale@example.org"}
	a.call(t, "change-password", record{"currentPassword": "wrong", "newPassword": rand.Text()}, actor, denied)
	if len(a.events) != 0 {
		t.Fatal("unexpected write on failure")
	}
	next := rand.Text()
	old := a.login(t)["refreshToken"]
	a.events = nil
	a.api = a.service(unavailableSessions{a.db})
	result := a.call(t, "change-password", record{"currentPassword": a.password, "newPassword": next}, actor, "")
	if result["sessionsRevoked"] != false || result["changed"] != true {
		t.Error("partial failure hidden")
	}
	if len(a.events) != 2 || a.events[0].EventName != "IAM_USER_PASSWORD_CHANGED" || a.events[1].EventName != "IAM_AUTH_SESSION_REVOCATION_FAILED" {
		t.Error("missing change or revocation failure audit")
	}
	failure := a.events[1]
	if failure.Actor["userId"] != "u" || failure.Entity["userId"] != "u" || failure.CorrelationID != "trace" || failure.Metadata["ipAddress"] != "192.0.2.1" || failure.Metadata["userAgent"] != "test" || failure.Reason != "session cleanup failed" {
		t.Error("unsafe or incomplete failure audit")
	}
	raw, _ := json.Marshal(a.events)
	if strings.Contains(string(raw), next) || strings.Contains(string(raw), a.password) || strings.Contains(string(raw), "passwordHash") {
		t.Fatal("secret in event")
	}
	a.api = a.service(a.db)
	a.call(t, "refresh", record{"refreshToken": old}, nil, denied)
	a.password = next
	a.login(t)
}
func TestNodeStaleActor(t *testing.T) {
	a := newAccount(t)
	a.call(t, "change-password", record{"currentPassword": a.password, "newPassword": rand.Text()}, record{"userId": "stale"}, denied)
}

func TestNodeBeginFailure(t *testing.T) {
	a := newAccount(t)
	a.db.Close()
	err := a.db.Transaction(t.Context(), func(app.Tx) error { t.Fatal("callback ran outside a transaction"); return nil })
	if err == nil {
		t.Fatal("failed begin swallowed")
	}
}

func TestNodeAccountChanges(t *testing.T) {
	a := newAccount(t)
	login := a.login(t)
	err := a.db.Transaction(t.Context(), func(tx app.Tx) error {
		return tx.Save("roles", "operator", 2, record{"name": "operator", "isArchived": false, "version": 2, "permissions": []string{"asset:archive"}})
	})
	if err != nil {
		t.Fatal(err)
	}
	next := a.call(t, "refresh", record{"refreshToken": login["refreshToken"]}, nil, "")
	_, grants, err := a.auth.Tokens().Verify(next["accessToken"].(string))
	if err != nil || slices.Contains(grants, "asset:update") || !slices.Contains(grants, "asset:archive") {
		t.Fatal("stale grants")
	}
	fail := func(email, password string) (app.Problem, time.Duration) {
		start := time.Now()
		data, err := a.api.Authenticate(t.Context(), app.AuthRequest{Operation: "login", Input: record{"email": email, "password": password}, Now: a.now})
		var p app.Problem
		if data != nil || !errors.As(err, &p) || p.Code != denied {
			t.Fatal("accepted invalid credentials")
		}
		return p, time.Since(start)
	}
	address := "user@example.org"
	// Compare medians to reduce scheduler noise. Use fewer than five
	// wrong passwords so none of the measurements enters lockout.
	var missing, known []time.Duration
	var unknown app.Problem
	for i := range 3 {
		first, second := "missing@example.org", address
		if i%2 == 1 {
			first, second = second, first
		}
		p, x := fail(first, rand.Text())
		q, y := fail(second, rand.Text())
		if p != q {
			t.Fatal("identity disclosed by failure")
		}
		if i%2 == 1 {
			x, y = y, x
		}
		unknown = p
		missing = append(missing, x)
		known = append(known, y)
	}
	slices.Sort(missing)
	slices.Sort(known)
	if max(missing[1], known[1])*2 >= 3*min(missing[1], known[1]) {
		t.Error("missing and wrong credentials distinguishable")
	}
	a.update(t, func(u record) { u["status"] = "suspended" })
	fail(address, a.password)
	a.update(t, func(u record) { u["isArchived"] = true; u["status"] = "active" })
	archived, _ := fail(address, a.password)
	if archived != unknown || a.events[len(a.events)-1].Reason != "unknown-email" {
		t.Error("archived account disclosed")
	}
}

func TestNodeAuditCoverage(t *testing.T) {
	a := newAccount(t)
	a.call(t, "login", record{"email": "user@example.org", "password": rand.Text()}, nil, denied)
	first := record{"refreshToken": a.login(t)["refreshToken"]}
	a.call(t, "refresh", first, nil, "")
	a.call(t, "refresh", first, nil, denied)
	a.call(t, "logout", record{"refreshToken": a.login(t)["refreshToken"]}, nil, "")
	names := []string{"LOGIN_FAILED", "LOGIN_SUCCEEDED", "REFRESHED", "SESSION_REUSE_DETECTED", "LOGIN_SUCCEEDED", "LOGGED_OUT"}
	if len(a.events) != len(names) {
		t.Fatalf("unexpected event count %d", len(a.events))
	}
	for i, name := range names {
		e := a.events[i]
		if e.EventName != "IAM_AUTH_"+name || e.Module != "auth" || e.ID != "u" || e.Entity["userId"] != "u" || e.CorrelationID != "trace" {
			t.Errorf("incorrect audit target for %s", name)
		}
	}
}

// Supply a snapshot read before the competing revocation. The real SQL
// adapter must reject the stale version when rotation tries to persist it.
type staleSessionRepo struct {
	app.Repository
	snapshot record
}
type staleSessionTx struct {
	app.Tx
	snapshot record
}

func (r staleSessionRepo) Transaction(ctx context.Context, fn func(app.Tx) error) error {
	return r.Repository.Transaction(ctx, func(tx app.Tx) error { return fn(staleSessionTx{tx, r.snapshot}) })
}
func (s staleSessionTx) Visit(key string, q app.Query, yield func(record) bool) error {
	if key == "sessions" && q.Equal["refreshTokenHash"] == s.snapshot["refreshTokenHash"] {
		yield(s.snapshot)
		return nil
	}
	return s.Tx.Visit(key, q, yield)
}

func TestNodeRefreshAfterRevocation(t *testing.T) {
	for _, op := range []string{"logout", "family"} {
		t.Run(op, func(t *testing.T) {
			a := newAccount(t)
			first := record{"refreshToken": a.login(t)["refreshToken"]}
			current := first
			if op == "family" {
				current = record{"refreshToken": a.call(t, "refresh", first, nil, "")["refreshToken"]}
			}
			var snapshot record
			if err := a.db.Transaction(t.Context(), func(tx app.Tx) error {
				return tx.Visit("sessions", app.Query{}, func(r record) bool {
					if r["revokedAt"] == nil {
						snapshot = r
					}
					return true
				})
			}); err != nil || snapshot == nil {
				t.Fatal("no active session", err)
			}
			if op == "family" {
				a.call(t, "refresh", first, nil, denied)
			} else {
				a.call(t, "logout", first, nil, "")
			}
			a.api = a.service(staleSessionRepo{a.db, snapshot})
			before := len(a.events)
			if data := a.call(t, "refresh", current, nil, denied); data != nil || len(a.events) != before {
				t.Fatal("stale refresh published success")
			}
			var count int
			if err := a.db.QueryRow("SELECT count(*) FROM kp_records WHERE module='sessions' AND data ->> 'revokedAt' IS NULL").Scan(&count); err != nil || count != 0 {
				t.Error("revived session")
			}
		})
	}
}

// Force the losing transaction to resume from the same pre-rotation
// snapshot as the winner. This distinguishes a write conflict from a
// later replay, which must revoke the entire family.
func TestNodeRotationConflict(t *testing.T) {
	a := newAccount(t)
	token := record{"refreshToken": a.login(t)["refreshToken"]}
	var snapshot record
	if err := a.db.Transaction(t.Context(), func(tx app.Tx) error {
		return tx.Visit("sessions", app.Query{}, func(r record) bool { snapshot = r; return false })
	}); err != nil || snapshot == nil {
		t.Fatal("missing active session", err)
	}
	winner := a.call(t, "refresh", token, nil, "")
	a.api = a.service(staleSessionRepo{a.db, snapshot})
	if result := a.call(t, "refresh", token, nil, denied); result != nil {
		t.Error("race loser returned credentials")
	}
	var active int
	err := a.db.Transaction(t.Context(), func(tx app.Tx) error {
		return tx.Visit("sessions", app.Query{}, func(s record) bool {
			if s["revokedAt"] == nil {
				active++
				if s["refreshTokenHash"] != identity.Digest(winner["refreshToken"].(string)) {
					t.Error("wrong rotation won")
				}
			}
			return true
		})
	})
	if err != nil || active != 1 || len(a.events) != 2 {
		t.Errorf("active=%d audits=%d err=%v", active, len(a.events), err)
	}
}
