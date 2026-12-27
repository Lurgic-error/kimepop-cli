package adapters

import (
	"database/sql"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestDocumentRequirements(t *testing.T) {
	for _, s := range []schema.Spec{
		{Storage: "relational"}, {Fields: map[string]schema.Field{"secret": {Type: "encrypted"}}},
		{IdempotencySeconds: 10}, {ReplicaReads: true}, {Files: true}, {AuditTrail: true},
		{CustomActions: map[string]schema.Action{"send": {Async: true}}},
		{QueryPolicy: &schema.QueryPolicy{Summary: true}},
	} {
		if ValidateDocument(schema.Module{Spec: s}) == nil {
			t.Errorf("unsafe spec accepted: %+v", s)
		}
	}
}

func TestOracleDocumentSerializationGuard(t *testing.T) {
	db := sql.OpenDB(oracleFixture{})
	defer db.Close()
	db.SetMaxOpenConns(1)
	if err := Install(t.Context(), db, "oracle"); err != nil {
		t.Fatal(err)
	}
	managed := ManagedSQL{SQL{DB: db, Engine: "oracle", Scope: "service"}}
	check := func(want bool) {
		t.Helper()
		ran := false
		err := managed.Transaction(t.Context(), func(tx app.Tx) error { ran = true; return nil })
		if (err == nil) != want || ran != want {
			t.Fatalf("ran=%v, expected=%v, error=%v", ran, want, err)
		}
		if (managed.PingContext(t.Context()) == nil) != want {
			t.Error("readiness must require the guard")
		}
	}
	check(false)
	if _, err := db.Exec(oracleGuardInsert); err != nil {
		t.Fatal(err)
	}
	check(true)
	if _, err := db.Exec("UPDATE kp_documents SET revision=2"); err != nil {
		t.Fatal(err)
	}
	check(false)
}
