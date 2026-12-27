package store_test

import (
	"crypto/rand"
	"encoding/base64"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestEncryptedRepository(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { encryptedRepository(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, encryptedRepository) })
}

func encryptedRepository(t *testing.T, driver, dsn string) {
	var m app.Module
	m.Key = "case"
	m.ID = "caseId"
	m.Fields = map[string]schema.Field{"note": {Type: "encrypted"}}
	key := make([]byte, 32)
	rand.Read(key)
	t.Setenv("KIMEPOP_FIELD_KEY", base64.StdEncoding.EncodeToString(key))
	db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tx := func(fn func(app.Tx) error) error { return db.Transaction(t.Context(), fn) }
	if err := tx(func(unit app.Tx) error {
		for _, id := range []string{"first", "second"} {
			record := app.Record{"caseId": id, "note": "confidential", "version": 1}
			if err := unit.Save("case", id, 1, record); err != nil {
				return err
			}
			if err := unit.SaveCopies("case", id, 1, record); err != nil {
				return err
			}
			if record["note"] != "confidential" {
				t.Fatal("input mutated")
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var one, two string
	if err := db.QueryRow("SELECT data ->> 'note' FROM kp_records WHERE id='first'").Scan(&one); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow("SELECT data ->> 'note' FROM kp_records WHERE id='second'").Scan(&two); err != nil {
		t.Fatal(err)
	}
	if one == two || strings.Contains(one, "confidential") || strings.Contains(two, "confidential") {
		t.Fatal("encryption failure")
	}
	if err := tx(func(unit app.Tx) error {
		n := 0
		err := unit.Visit("case", app.Query{}, func(row app.Record) bool {
			if row["note"] == "confidential" {
				n++
			}
			return true
		})
		if n != 2 {
			t.Fatal("records unavailable", n)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("UPDATE kp_records SET data=(SELECT data FROM kp_records WHERE id='first') WHERE id='second'"); err != nil {
		t.Fatal(err)
	}
	if err := tx(func(unit app.Tx) error { _, err := unit.Get("case", "second"); return err }); err == nil {
		t.Fatal("accepted transplanted ciphertext")
	}
}
