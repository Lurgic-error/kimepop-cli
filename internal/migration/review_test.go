package migration

import (
	"bytes"
	"database/sql"
	"io"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestUniqueReviewBeforeWriting(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "check.sqlite")
	t.Setenv("DATABASE_URL", dbPath)
	p := FromModules(t.TempDir(), "example", "sqlite", false, map[string]schema.Module{
		"ticket": {Key: "ticket", ID: "ticketId", Spec: schema.Spec{Fields: map[string]schema.Field{
			"label": {Type: "string"}, "code": {Type: "string"},
		}}},
	})
	for _, argv := range [][]string{{"create", "baseline"}, {"apply"}} {
		if err := p.Run(t.Context(), argv, false, io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	execute := func(sql string) {
		t.Helper()
		if _, err := db.Exec(sql); err != nil {
			t.Fatal(err)
		}
	}
	execute("INSERT INTO kp_records VALUES('ticket','t1',1,'{\"label\":\"A\",\"code\":\"private\",\"isArchived\":false}'),('ticket','t2',1,'{\"label\":\"A\",\"code\":\"private\",\"isArchived\":true}'),('ticket','t3',1,'{}'),('ticket','t4',1,'{}')")
	check := func(blocked bool) {
		t.Helper()
		var report bytes.Buffer
		err := p.Run(t.Context(), []string{"check"}, false, &report)
		if blocked && (err == nil || !strings.Contains(err.Error(), "duplicate") || !strings.Contains(err.Error(), "unique")) {
			t.Fatalf("expected duplicate warning, got %v", err)
		}
		if !blocked && err != nil {
			t.Fatal(err)
		}
		if strings.Contains(report.String(), "private") || err != nil && strings.Contains(err.Error(), "private") {
			t.Fatal("exposed a private value")
		}
	}
	check(false)
	p.Modules[0].Fields["code"] = schema.Field{Type: "string", Unique: true}
	check(true)
	p.Modules[0].Fields["code"] = schema.Field{Type: "string"}
	i := schema.Index{Fields: map[string]schema.IndexDirection{"code": 1, "label": -1}}
	i.Options.Unique = true
	i.Options.Partial = map[string]any{"isArchived": false}
	p.Modules[0].Indexes = []schema.Index{i}
	check(false)
	execute("UPDATE kp_records SET data=json_set(data,'$.isArchived',json('false')) WHERE id='t2'")
	check(true)
	execute("UPDATE kp_records SET data=json_set(data,'$.code','different') WHERE id='t2'")
	check(false)
}
