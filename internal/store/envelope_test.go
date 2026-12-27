package store_test

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"path/filepath"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestEnvelopeRotation(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "keys.db")
	ctx := t.Context()
	key := func() []byte { v := make([]byte, 32); rand.Read(v); return v }
	t.Setenv("KIMEPOP_FIELD_KEY", base64.StdEncoding.EncodeToString(key()))
	mods := []app.Module{{Module: schema.Module{Key: "case", ID: "caseId", Spec: schema.Spec{Fields: map[string]schema.Field{"note": {Type: "encrypted"}}}}}}
	db, err := store.Open(ctx, "sqlite", dsn, mods)
	if err != nil {
		t.Fatal(err)
	}
	row := app.Record{"caseId": "id", "note": "confidential"}
	save := func(version int) {
		t.Helper()
		if err := db.Transaction(ctx, func(tx app.Tx) error { return tx.Save("case", "id", version, row) }); err != nil {
			t.Fatal(err)
		}
	}
	save(1)
	db.Close()
	keys := map[string][]byte{"k1": key(), "k2": key()}
	index := key()
	mods[0].Fields["note"] = schema.Field{Type: "encrypted", ExactMatch: true}
	active := "k1"
	provider := store.WithFieldKeys(func(context.Context) (store.FieldKeys, error) {
		return store.FieldKeys{Active: active, Keys: keys, Search: index}, nil
	})
	open := func() {
		t.Helper()
		var err error
		db, err = store.Open(ctx, "sqlite", dsn, mods, provider)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
	}
	read := func() {
		t.Helper()
		if err := db.Transaction(ctx, func(tx app.Tx) error {
			got, err := tx.Get("case", "id")
			if err == nil && got["note"] != "confidential" {
				t.Fatal("lost value")
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	open()
	read()
	save(2)
	var raw string
	if err = db.QueryRow("select data from kp_records where id='id'").Scan(&raw); err != nil || strings.Contains(raw, "confidential") || !strings.Contains(raw, "kp-v2.k1.") {
		t.Fatal("envelope missing", err)
	}
	db.Close()
	active = "k2"
	open()
	read()
	save(3)
	db.Close()
	delete(keys, "k1")
	open()
	read()
	for _, v := range []string{"wrong", "confidential"} {
		n := 0
		if err = db.Transaction(ctx, func(tx app.Tx) error {
			return tx.Visit("case", app.Query{EncryptedEqual: map[string]string{"note": v}}, func(r app.Record) bool { n++; return true })
		}); err != nil || (v == "wrong") != (n == 0) {
			t.Fatal("token match", err, n)
		}
	}
	if _, err = db.Exec("UPDATE kp_records SET data=$1", raw); err != nil {
		t.Fatal(err)
	}
	if err = db.Transaction(ctx, func(tx app.Tx) error { _, err := tx.Get("case", "id"); return err }); err == nil {
		t.Fatal("retired key allowed")
	}
}
