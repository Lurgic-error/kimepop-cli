package application

import (
	"crypto/rand"

	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestNodeAuthClaims(t *testing.T) {
	auth := Auth{ActorFields: []string{"office", "joined"}, Secret: []byte(rand.Text() + rand.Text())}
	if auth.Snapshot(nil) != nil {
		t.Error("missing principal must stay anonymous")
	}
	if actor := auth.Snapshot(Record{"userId": "u9"}); actor["userId"] != "u9" || actor["email"] != nil {
		t.Error("ID-only principal")
	}
	day := time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)
	user := Record{"userId": "u", "fullName": "Test", "email": "a@example.org", "joined": day, "office": "HQ", "password": rand.Text(), "permissions": []string{"*"}}
	if len((Auth{}).Snapshot(user)) != 3 {
		t.Error("default actor exposes extra fields")
	}
	actor := auth.Snapshot(user)
	if actor["joined"] != day || len(actor) != 5 {
		t.Error("lost date or wrong projection")
	}
	token, err := auth.Tokens().Sign(actor, []string{"asset:read"})
	if err != nil {
		t.Fatal(err)
	}
	claims, grants, err := auth.Tokens().Verify(token)
	expected := Record{"userId": "u", "fullName": "Test", "email": "a@example.org", "joined": day.Format(time.RFC3339), "office": "HQ"}
	if err != nil || !reflect.DeepEqual(auth.Snapshot(claims), expected) || !reflect.DeepEqual(grants, []string{"asset:read"}) {
		t.Error("actor did not round-trip")
	}
}

func TestNodeProjection(t *testing.T) {
	for _, key := range []string{"users", "sessions", "ordinary"} {
		for _, op := range []string{"create", "update", "archive", "restore"} {
			t.Run(key+"/"+op, func(t *testing.T) {
				db := &memoryUnit{record: Record{"version": 1, "id": "x", "name": "before", "createdBy": Record{"userId": "maker"}, "createdAt": "original", "isArchived": op == "restore", "_id": "driver", "__v": 2}}
				m := Module{Authorize: func(Record, string, Record) bool { return true }, Validate: func(Record) error { return nil }}
				m.ID, m.Key, m.IAM = "id", key, key != "ordinary"
				m.Fields = map[string]schema.Field{"name": {Type: "string"}, "password": {Type: "string", InputOnly: true}}
				fields := []string{"passwordHash", "refreshTokenHash", "credentialRevision"}
				for _, k := range fields {
					db.record[k] = "original"
					m.Fields[k] = schema.Field{Type: "string", Default: "original"}
				}
				input := Record{"name": "after"}
				if op == "create" {
					input["password"] = rand.Text()
				}
				if op == "archive" || op == "restore" {
					input = Record{"reason": "test"}
				}
				check := func(r Record) {
					if r == nil {
						return
					}
					for _, k := range []string{"_id", "__v", "password", "status"} {
						if _, ok := r[k]; ok {
							t.Errorf("unexpected %s", k)
						}
					}
					for _, k := range fields {
						if _, ok := r[k]; ok == m.IAM {
							t.Errorf("incorrect projection of %s", k)
						}
					}
				}
				m.OnEvent = func(e Event) { check(e.Entity); check(e.Previous) }
				data, _, err := New(db, []Module{m}, Auth{}).Execute(t.Context(), Request{Module: m, Actor: Record{"userId": "editor"}, ID: "x", Route: schema.Route{Action: op}, Items: []Record{input}})
				if err != nil {
					t.Fatal(err)
				}
				r := data.(Record)
				check(r)
				check(db.audit.Entity)
				check(db.audit.Previous)
				if op != "create" && (r["version"] != 2 || r["createdAt"] != "original" || r["createdBy"].(Record)["userId"] != "maker") {
					t.Error("lost immutable fields")
				}
			})
		}
	}
}
func TestNodeGuardOrder(t *testing.T) {
	for _, op := range []string{"create", "find", "update", "archive", "restore", "changeStatus", "delete"} {
		t.Run(op, func(t *testing.T) {
			db := &memoryUnit{record: Record{"version": 7, "isSystem": true}}
			calls := 0
			m := Module{Authorize: func(_ Record, action string, _ Record) bool { calls++; return false }, Validate: func(Record) error { t.Fatal("validation before policy"); return nil }}
			m.Key = "roles"
			m.IAM = true
			_, _, err := New(db, []Module{m}, Auth{}).Execute(t.Context(), Request{Module: m, Actor: Record{"userId": "u"}, ID: "x", Route: schema.Route{Action: op}, Items: []Record{{}}})
			if !errors.Is(err, forbidden) || calls != 1 || db.saved != 0 || db.audit.ID != "" {
				t.Fatalf("policy bypass or state disclosure: %v", err)
			}
		})
	}
}

func TestActorDateRoundTrip(t *testing.T) {
	auth := Auth{Secret: []byte(rand.Text() + rand.Text()), ActorFields: []string{"joined", "office"}, ActorDateFields: []string{"joined"}}

	day := time.Date(2025, 3, 2, 7, 8, 9, 123000000, time.UTC)
	want := Record{"userId": "u", "email": nil, "fullName": "Ada", "joined": day, "office": nil}
	for _, alias := range []string{"id", "_id", "userId"} {
		got := auth.Snapshot(Record{alias: "u", "name": "Ada", "joined": day, "password": "private"})
		if !reflect.DeepEqual(got, want) {
			t.Errorf("wrong projection for %s", alias)
		}
	}
	token, err := auth.Tokens().Sign(want, []string{"read"})
	if err != nil {
		t.Fatal(err)
	}
	claims, _, err := auth.Tokens().Verify(token)
	if err != nil || !reflect.DeepEqual(auth.Snapshot(claims), want) {
		t.Error("declared date lost in JWT round trip")
	}
	if auth.Snapshot(Record{"joined": "bad"})["joined"] != "bad" {
		t.Error("coerced invalid date")
	}
}

func TestScalarActor(t *testing.T) {
	auth := Auth{}
	if !reflect.DeepEqual(auth.Snapshot("u9"), Record{"userId": "u9", "fullName": nil, "email": nil}) {
		t.Fatal("scalar principal projection")
	}
}
