package application_test

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestDirectorySync(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, "sqlite", ":memory:", nil, store.WithScope("north", "cases"), store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	pub, _, _ := ed25519.GenerateKey(nil)
	raw, _ := json.Marshal(map[string]string{"key": base64.RawURLEncoding.EncodeToString(pub)})
	authority, err := identity.NewAuthority("issuer", "cases", "north", "audit", "sync", raw)
	if err != nil {
		t.Fatal(err)
	}
	auth := app.Auth{Issuer: "issuer", Audience: "cases", DirectoryClient: "sync", Authority: authority, Revocations: db}
	a := app.New(db, nil, auth)
	q := app.DirectoryCommand{Actor: app.Record{"userId": "sync", "principalType": "service", "tenantId": "north"}, Grants: []string{"directory:write", "directory:sync"}}
	one := app.DirectoryEntry{ExternalID: "u1", UserName: "first", Active: true}
	two := app.DirectoryEntry{ExternalID: "u2", UserName: "second", Active: true}
	sync := func(command app.DirectoryCommand, source string, entries []app.DirectoryEntry, want int) {
		t.Helper()
		n, err := a.SyncDirectory(ctx, command, source, entries)
		if (err == nil) != (want >= 0) || want >= 0 && n != want {
			t.Fatal("unexpected sync result", n, err, want)
		}
	}
	access := func(id string, issued int64, want bool) {
		t.Helper()
		_, err := auth.DirectoryIdentity(ctx, app.Record{"userId": id, "tenantId": "north", "iat": float64(issued)})
		if (err == nil) != want {
			t.Fatal("incorrect principal status", id, want)
		}
	}
	subset := q
	subset.Grants = []string{"directory:write"}
	sync(subset, "source", []app.DirectoryEntry{one}, -1)
	other := q
	other.Actor = app.Record{"userId": "sync", "tenantId": "south", "principalType": "service"}
	sync(other, "source", []app.DirectoryEntry{one}, -1)
	sync(q, "source", nil, -1)
	sync(q, "source", []app.DirectoryEntry{one, one}, -1)
	sync(q, "source", []app.DirectoryEntry{one, two}, 2)
	sync(q, "source", []app.DirectoryEntry{two, one}, 0)
	sync(q, "different", []app.DirectoryEntry{two}, -1)
	old := time.Now().Unix() - 10
	access("u1", old, true)
	access("u2", old, true)
	one.Active = false
	conflict := two
	conflict.UserName = "renamed"
	sync(q, "source", []app.DirectoryEntry{one, conflict}, -1)
	access("u1", old, true)
	sync(q, "source", []app.DirectoryEntry{one}, 2)
	access("u1", old, false)
	access("u2", old, false)
	sync(q, "source", []app.DirectoryEntry{two}, 1)
	access("u2", old, false)
	access("u2", time.Now().Unix()+1, true)
	var n int
	if err := db.QueryRow("select count(*) from kp_audit where module='_kp_directory'").Scan(&n); err != nil || n != 5 {
		t.Fatal(n, err)
	}
	if err := db.QueryRow("select count(*) from kp_outbox").Scan(&n); err != nil || n != 5 {
		t.Fatal(n, err)
	}
}
