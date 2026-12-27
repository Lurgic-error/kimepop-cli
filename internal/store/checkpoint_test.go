package store_test

import (
	"bytes"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestAuditCheckpoint(t *testing.T) {
	checkpointContract(t, "sqlite", ":memory:")
	postgresContract(t, checkpointContract)
}

func checkpointContract(t *testing.T, driver, dsn string) {
	ctx := t.Context()
	db, err := store.Open(ctx, driver, dsn, nil, store.WithScope("north", "fees"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	add := func(id string) {
		t.Helper()
		err := db.Transaction(ctx, func(tx app.Tx) error {
			return tx.Audit(app.Event{Module: "case", ID: id, EventID: id, Reason: "sensitive"})
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	add("b")
	add("d")
	var proof bytes.Buffer
	if err := db.AuditCheckpoint(ctx, &proof); err != nil {
		t.Fatal(err)
	}
	raw := proof.String()
	if raw == "" || strings.Contains(raw, "sensitive") {
		t.Fatal("invalid checkpoint")
	}
	for _, id := range []string{"a", "c", "e"} {
		add(id)
	}
	verify := func(s string) error { return db.VerifyCheckpoint(ctx, strings.NewReader(s)) }
	if err := verify(raw); err != nil {
		t.Fatal("new audit invalidated checkpoint", err)
	}
	for _, bad := range []string{"", raw[:len(raw)/2], raw + "extra\n", strings.Replace(raw, "\n", "\n00", 1)} {
		if verify(bad) == nil {
			t.Error("accepted malformed checkpoint")
		}
	}
	for _, q := range []string{"UPDATE kp_audit SET id='changed' WHERE id='b'", "DELETE FROM kp_audit WHERE id='d'"} {
		if _, err := db.ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
		if verify(raw) == nil {
			t.Error("missed change", q)
		}
		if _, err := db.ExecContext(ctx, "UPDATE kp_audit SET id='b' WHERE id='changed'"); err != nil {
			t.Fatal(err)
		}
	}
}
