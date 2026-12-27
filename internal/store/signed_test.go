package store_test

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"strings"
	"testing"
)

func TestSignedAudit(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	db, err := store.Open(ctx, "sqlite", ":memory:", nil, store.WithScope("north", "orders"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	write := func(id string) {
		if err := db.Transaction(ctx, func(tx app.Tx) error {
			return tx.Audit(app.Event{Module: "order", ID: id, EventID: id, Reason: "private"})
		}); err != nil {
			t.Fatal(err)
		}
	}
	write("a")
	write("b")
	var buf bytes.Buffer
	if err = db.SignCheckpoint(ctx, &buf, priv); err != nil {
		t.Fatal(err)
	}
	verify := func(raw string) error { return db.VerifySignedCheckpoint(ctx, strings.NewReader(raw), pub) }
	raw := buf.String()
	if strings.Contains(raw, "private") || verify(raw) != nil {
		t.Fatal("signature or disclosure")
	}
	write("c")
	if err = verify(raw); err != nil {
		t.Fatal("append", err)
	}
	if verify(raw+"trailing") == nil || verify(raw[:len(raw)/2]) == nil || verify(strings.Replace(raw, "\n", "\nx", 1)) == nil {
		t.Fatal("invalid package accepted")
	}
	if _, err = db.Exec("delete from kp_audit where id='b'"); err != nil {
		t.Fatal(err)
	}
	if verify(raw) == nil {
		t.Fatal("missing event")
	}
}
