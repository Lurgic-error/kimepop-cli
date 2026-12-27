package adapters

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func protectedDocuments() app.Module {
	return app.Module{Module: schema.Module{Key: "claims", ID: "claimId", Spec: schema.Spec{Fields: map[string]schema.Field{
		"memo":    {Type: "encrypted"},
		"subject": {Type: "string", Index: true},
	}}}}
}

func TestDocumentProtectionCapabilities(t *testing.T) {
	m := protectedDocuments()
	for _, engine := range []string{"mysql", "mongodb", "sqlserver", "oracle", "sqlite", ""} {
		if (ValidateDocument(m.Module, engine) == nil) != (engine == "mysql" || engine == "mongodb") {
			t.Errorf("wrong encrypted capability for %q", engine)
		}
	}
	yes := true
	for _, f := range []schema.Field{
		{Type: "encrypted", ExactMatch: true}, {Type: "encrypted", Index: true}, {Type: "encrypted", Unique: true}, {Type: "encrypted", OneToOne: true},
		{Type: "encrypted", Array: true}, {Type: "encrypted", Searchable: true}, {Type: "encrypted", Filterable: &yes},
		{Type: "encrypted", InList: &yes}, {Type: "encrypted", Default: "unsafe"}, {Type: "encrypted", Example: "unsafe"},
		{Type: "object", Properties: map[string]schema.Field{"nested": {Type: "object", Properties: map[string]schema.Field{"memo": {Type: "encrypted"}}}}},
	} {
		m := protectedDocuments()
		m.Fields["memo"] = f
		for _, engine := range []string{"mysql", "mongodb"} {
			if ValidateDocument(m.Module, engine) == nil {
				t.Errorf("%s accepted unsafe encrypted option", engine)
			}
		}
	}
	m.Indexes = []schema.Index{{Fields: map[string]schema.IndexDirection{"subject": 1, "memo": 1}}}
	if ValidateDocument(m.Module, "mysql") == nil || ValidateDocument(m.Module, "mongodb") == nil {
		t.Fatal("protected field included in composite index")
	}
}

func TestDocumentProtectionMissingKey(t *testing.T) {
	t.Setenv("KIMEPOP_FIELD_KEYS", "")
	for _, key := range []string{"", "not-a-key"} {
		t.Setenv("KIMEPOP_FIELD_KEY", key)
		modules := []app.Module{protectedDocuments()}
		_, sqlErr := OpenDocument(t.Context(), "mysql", "", "isolated", modules)
		_, mongoErr := OpenMongo(t.Context(), "mongodb://127.0.0.1:0/test", "isolated", modules, false)
		for engine, err := range map[string]error{"mysql": sqlErr, "mongodb": mongoErr} {
			if err == nil || !strings.Contains(err.Error(), "KIMEPOP_FIELD_KEY") {
				t.Errorf("%s: missing key must fail before connecting", engine)
			}
		}
	}
}

const privateInput = "synthetic-private-note"

func protectionFixture(t *testing.T) SQL {
	t.Helper()
	t.Setenv("KIMEPOP_FIELD_KEYS", "")
	key := make([]byte, 32)
	rand.Read(key)
	t.Setenv("KIMEPOP_FIELD_KEY", base64.StdEncoding.EncodeToString(key))
	repo := numberFixture(t)
	repo.protection = testProtection(t)
	return repo
}
func testProtection(t *testing.T) store.DocumentProtection {
	t.Helper()
	p, err := store.ProtectDocuments(t.Context(), []app.Module{protectedDocuments()})
	if err != nil {
		t.Fatal(err)
	}
	return p
}
func rawClaim(t *testing.T, repo SQL) app.Record {
	t.Helper()
	var raw string
	if err := repo.DB.QueryRow("SELECT payload FROM kp_documents WHERE bucket=?", key("record", repo.Scope, "claims")).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var d document
	if json.Unmarshal([]byte(raw), &d) != nil {
		t.Fatal("invalid fixture")
	}
	var row app.Record
	reader := json.NewDecoder(strings.NewReader(d.Payload))
	reader.UseNumber()
	if reader.Decode(&row) != nil {
		t.Fatal("invalid record")
	}
	return row
}
func TestDocumentProtectionReadWrite(t *testing.T) {
	repo := protectionFixture(t)
	ctx := t.Context()
	row := app.Record{"claimId": "a", "version": 1, "subject": "Open", "memo": privateInput}
	e := app.Event{EventID: "ev1", Module: "claims", ID: "a", EventName: "CREATED", OccurredAt: "2026-12-24T00:00:00Z", Entity: row, Previous: row, Changes: row}
	if err := repo.Transaction(ctx, func(tx app.Tx) error {
		if err := tx.Save("claims", "a", 1, row); err != nil {
			return err
		}
		return tx.Audit(e)
	}); err != nil {
		t.Fatal(err)
	}
	if row["memo"] != privateInput {
		t.Fatal("caller record mutated")
	}
	sealed, _ := rawClaim(t, repo)["memo"].(string)
	if !strings.HasPrefix(sealed, "kp-v1.") || strings.Contains(sealed, privateInput) {
		t.Error("unprotected document payload")
	}
	var raw string
	if err := repo.DB.QueryRow("SELECT payload FROM kp_documents WHERE bucket=?", key("audit", repo.Scope)).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(raw, privateInput) || strings.Contains(raw, "memo") || !strings.Contains(raw, "Open") {
		t.Error("audit leaked the protected field or lost public data")
	}
	if err := repo.Transaction(ctx, func(tx app.Tx) error {
		seen := 0
		if err := tx.(app.HistoryReader).History("claims", "a", "", func(event app.Event) bool {
			seen++
			if event.Entity["subject"] != "Open" || event.Entity["memo"] != nil || event.Previous["memo"] != nil || event.Changes["memo"] != nil {
				t.Error("history leaked protected fields")
			}
			return true
		}); err != nil {
			return err
		}
		if seen != 1 {
			t.Error("missing history")
		}
		r, err := tx.Get("claims", "a")
		if err != nil {
			return err
		}
		if r["memo"] != privateInput {
			t.Error("Get lost protected value")
		}
		if err := tx.SaveCopies("claims", "a", 1, r); err != nil {
			return err
		}
		seen = 0
		if err := tx.Visit("claims", app.Query{Equal: map[string]string{"subject": "Open"}}, func(r app.Record) bool {
			seen++
			if r["memo"] != privateInput {
				t.Error("Visit lost protected value")
			}
			return true
		}); err != nil {
			return err
		}
		if seen != 1 {
			t.Error("public filter broken")
		}
		for _, q := range []app.Query{
			{Equal: map[string]string{"memo": privateInput}}, {EncryptedEqual: map[string]string{"memo": privateInput}},
			{Boolean: map[string]bool{"memo": true}}, {PrefixField: "memo", Prefix: "a"},
			{Sort: []app.Order{{Field: "memo"}}}, {ReferenceField: "memo", IDs: []string{"a"}},
		} {
			if !errors.Is(tx.Visit("claims", q, func(app.Record) bool { return true }), errUnsupported) {
				t.Error("accepted a protected predicate or ordering")
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if rawClaim(t, repo)["memo"] == privateInput {
		t.Error("SaveCopies stored plaintext")
	}
	// Even a valid envelope from this record is ordinary text on input.
	row["memo"], row["version"] = sealed, 2
	if err := repo.Transaction(ctx, func(tx app.Tx) error { return tx.Save("claims", "a", 2, row) }); err != nil {
		t.Fatal(err)
	}
	if rawClaim(t, repo)["memo"] == sealed {
		t.Error("ordinary input was mistaken for a stored envelope")
	}
	if err := repo.Transaction(ctx, func(tx app.Tx) error {
		got, e := tx.Get("claims", "a")
		if got["memo"] != sealed {
			t.Error("literal envelope did not round trip")
		}
		return e
	}); err != nil {
		t.Fatal(err)
	}
}

func TestDocumentProtectionBackfill(t *testing.T) {
	repo := protectionFixture(t)
	ctx := t.Context()
	const large = json.Number("9007199254740993")
	row := app.Record{"claimId": "a", "version": 1, "memo": privateInput, "count": large, "number": "C-1"}
	if err := repo.Transaction(ctx, func(tx app.Tx) error { return tx.Save("claims", "a", 1, row) }); err != nil {
		t.Fatal(err)
	}
	sealed := rawClaim(t, repo)["memo"]
	if err := repo.Preview(ctx, func(reader app.Reader) error {
		if _, ok := reader.(app.Writer); ok {
			t.Fatal("preview exposes a writer")
		}
		got, err := reader.Get("claims", "a")
		if err != nil {
			return err
		}
		if got["memo"] != sealed {
			t.Error("read-only preview exposed plaintext")
		}
		return reader.Visit("claims", app.Query{}, func(r app.Record) bool {
			if r["memo"] != sealed {
				t.Error("schema preview exposed plaintext")
			}
			return true
		})
	}); err != nil {
		t.Fatal(err)
	}
	if err := repo.Transaction(ctx, func(tx app.Tx) error {
		visited := false
		if err := VisitStored(tx, "claims", func(r app.Record) bool {
			visited = true
			if r["memo"] != sealed {
				t.Error("schema application received a different projection from preview")
			}
			return true
		}); err != nil {
			return err
		}
		if !visited {
			t.Fatal("schema application skipped a document")
		}
		rows, err := NumberRecords(tx, "claims")
		if err != nil {
			return err
		}
		r := rows["a"]
		b, err := json.Marshal(r)
		if err != nil || strings.Contains(string(b), privateInput) || r["count"] != large {
			t.Fatal("number preview exposed a private field or changed a large integer")
		}
		if err := RegisterNumber(tx, "claims", "number", "a", "C-1", "2026-12-24T00:00:00Z"); err != nil {
			return err
		}
		r["version"] = 2
		r["metadata"] = app.Record{"numberStates": app.Record{"number": "issued"}}
		return tx.Save("claims", "a", 2, r)
	}); err != nil {
		t.Fatal(err)
	}
	raw := rawClaim(t, repo)
	if raw["memo"] != sealed || raw["count"] != large {
		t.Error("numbering changed an envelope or an exact field")
	}
	if err := repo.Transaction(ctx, func(tx app.Tx) error {
		got, err := tx.Get("claims", "a")
		if err != nil {
			return err
		}
		if got["memo"] != privateInput {
			t.Error("double encryption during number backfill")
		}
		rows, err := NumberRecords(tx, "claims")
		if err != nil {
			return err
		}
		replay := rows["a"]
		replay["claimId"], replay["version"] = "b", 1
		if err := tx.Save("claims", "b", 1, replay); err == nil {
			t.Error("reused a protected migration value under another record ID")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	wrong := protectionFixture(t).protection
	repo.protection = wrong
	if err := repo.Preview(ctx, func(r app.Reader) error {
		if _, err := r.Get("claims", "a"); err == nil {
			t.Error("preview accepted wrong key")
		}
		if _, err := NumberRecords(r, "claims"); err == nil {
			t.Error("number migration accepted wrong key")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestDocumentProtectionKeyring(t *testing.T) {
	repo := protectionFixture(t)
	ctx := t.Context()
	if err := repo.Transaction(ctx, func(tx app.Tx) error {
		return tx.Save("claims", "a", 1, app.Record{"memo": privateInput, "version": 1})
	}); err != nil {
		t.Fatal(err)
	}
	key := make([]byte, 32)
	rand.Read(key)
	ring, err := json.Marshal(store.FieldKeys{Active: "test", Keys: map[string][]byte{"test": key}})
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("KIMEPOP_FIELD_KEYS", string(ring))
	repo.protection = testProtection(t)
	if err := repo.Transaction(ctx, func(tx app.Tx) error {
		r, err := tx.Get("claims", "a")
		if err != nil {
			return err
		}
		if r["memo"] != privateInput {
			t.Fatal("v1 not readable during rotation")
		}
		r["version"] = 2
		return tx.Save("claims", "a", 2, r)
	}); err != nil {
		t.Fatal(err)
	}
	payload, _ := rawClaim(t, repo)["memo"].(string)
	if !strings.HasPrefix(payload, "kp-v2.") || strings.Contains(payload, privateInput) {
		t.Fatal("v2 envelope missing")
	}
	t.Setenv("KIMEPOP_FIELD_KEY", "")
	repo.protection = testProtection(t)
	if err := repo.Transaction(ctx, func(tx app.Tx) error {
		r, err := tx.Get("claims", "a")
		if err != nil {
			return err
		}
		if r["memo"] != privateInput {
			t.Fatal("v2 not readable after rotation")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
