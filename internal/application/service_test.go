package application

import (
	"context"
	"errors"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// A repository that keeps native integer versions, without a JSON round trip.
type memoryUnit struct {
	Tx
	record    Record
	saved     int
	audit     Event
	commitErr error
}

func (u *memoryUnit) Transaction(_ context.Context, run func(Tx) error) error {
	if err := run(u); err != nil {
		return err
	}
	return u.commitErr
}

func (u *memoryUnit) Get(string, string) (Record, error)      { return u.record, nil }
func (u *memoryUnit) Save(_, _ string, v int, _ Record) error { u.saved = v; return nil }
func (u *memoryUnit) Audit(e Event) error                     { u.audit = e; return nil }

func TestUpdateAcrossRepositories(t *testing.T) {
	for _, tc := range []struct {
		name             string
		stored, expected any
		failure          error
	}{
		{"integer", 1, 1, nil},
		{"JSON request", int64(1), float64(1), nil},
		{"stale", 2, 1, ErrConflict},
		{"fraction", 1, 1.5, ErrConflict},
		{"malformed record", "oops", nil, ErrConflict},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := &memoryUnit{record: Record{"version": tc.stored, "name": "first"}}
			m := Module{Authorize: func(Record, string, Record) bool { return true }, Validate: func(Record) error { return nil }}
			m.Key = "asset"
			m.Fields = map[string]schema.Field{"name": {Type: "string"}}
			body := Record{"name": "second"}
			if tc.expected != nil {
				body["version"] = tc.expected
			}
			_, _, err := New(db, []Module{m}, Auth{}).Execute(t.Context(), Request{Module: m, Actor: Record{"userId": "test"}, Route: schema.Route{Action: "update"}, ID: "asset1", Items: []Record{body}})
			if !errors.Is(err, tc.failure) {
				t.Fatalf("got %v, want %v", err, tc.failure)
			}
			if err == nil && (db.saved != 2 || db.audit.Previous["name"] != "first" || db.audit.Entity["name"] != "second") {
				t.Fatal("wrong version or audit snapshots")
			}
			if err != nil && db.saved != 0 {
				t.Fatal("persisted rejected update")
			}
		})
	}
}

func TestCommitFailureSuppressesSubscribers(t *testing.T) {
	db := &memoryUnit{commitErr: errors.New("commit failed")}
	m := Module{OnEvent: func(Event) { t.Error("subscriber ran after failed commit") }}
	m.Key = "asset"
	err := New(db, []Module{m}, Auth{}).transaction(t.Context(), func(tx Tx) error {
		return tx.Audit(Event{Module: m.Key})
	})
	if !errors.Is(err, db.commitErr) {
		t.Fatalf("commit error lost: %v", err)
	}
}

func TestSubscriberFailuresDoNotUndoCommit(t *testing.T) {
	db := &memoryUnit{}
	m := Module{OnEvent: func(Event) { panic("subscriber unavailable") }}
	m.Key = "asset"
	calls := 0
	next := m
	next.OnEvent = func(Event) { calls++ }
	err := New(db, []Module{m, next}, Auth{}).transaction(t.Context(), func(tx Tx) error { return tx.Audit(Event{Module: "asset"}) })
	if err != nil || calls != 1 {
		t.Fatalf("event fan out failed, calls=%d err=%v", calls, err)
	}
}

func TestConcurrentRefreshConflict(t *testing.T) {
	repo := &memoryUnit{record: Record{"userId": "u", "version": 1}}
	repo.commitErr = ErrConflict
	service := New(repo, nil, Auth{})
	_, err := service.Authenticate(t.Context(), AuthRequest{Operation: "refresh", Input: Record{"refreshToken": "used"}})
	var p Problem
	if !errors.As(err, &p) || p.Code != "AUTHENTICATION_ERROR" {
		t.Errorf("conflict leaked %v", err)
	}
}
func (u *memoryUnit) Visit(_ string, _ Query, yield func(Record) bool) error {
	if u.record != nil {
		yield(u.record)
	}
	return nil
}

func TestActionPolicy(t *testing.T) {
	for _, target := range []string{"query", "collection"} {
		t.Run(target, func(t *testing.T) {
			m := Module{Authorize: func(Record, string, Record) bool { return false }}
			m.Key = "task"
			m.CustomActions = map[string]schema.Action{"export": {Target: target}}
			_, _, err := New(&memoryUnit{}, []Module{m}, Auth{}).Execute(t.Context(), Request{Module: m, Actor: Record{"userId": "u"}, Route: schema.Route{Action: "export"}, Items: []Record{{}}})
			if !errors.Is(err, forbidden) {
				t.Fatalf("action ignored policy: %v", err)
			}
		})
	}
}

func TestNoAnonymousWrite(t *testing.T) {
	db := &memoryUnit{}
	m := Module{Authorize: func(Record, string, Record) bool { return true }, Validate: func(Record) error { return nil }}
	m.ID = "assetId"
	for _, actor := range []Record{nil, {}, {"userId": " "}, {"userId": 123}} {
		_, _, err := New(db, nil, Auth{}).Execute(t.Context(), Request{Module: m, Route: schema.Route{Action: "create"}, Actor: actor, Items: []Record{{}}})
		if err == nil || db.saved != 0 {
			t.Fatal("accepted anonymous write")
		}
	}
}
