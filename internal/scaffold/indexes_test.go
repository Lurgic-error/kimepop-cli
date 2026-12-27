package scaffold

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Mirrors tests/schemaIndexes.test.js and the index integration contracts.
func TestNodeIndexes(t *testing.T) {
	for _, tc := range []struct {
		name, extra string
		want        int
		conflict    string
	}{
		{"automatic", "", 1, ""},
		{"explicit", `{"fields":{"number":1}}`, 1, ""},
		{"leading", `{"fields":{"number":1,"client":-1}}`, 1, ""},
		{"descending", `{"fields":{"number":-1}}`, 1, ""},
		{"trailing", `{"fields":{"client":1,"number":1}}`, 2, ""},
		{"partial", `{"fields":{"number":1},"options":{"unique":true,"partialFilterExpression":{"number":{"$type":"string"}}}}`, 2, ""},
		{"named partial", `{"fields":{"number":1},"options":{"name":"partial","partialFilterExpression":{"status":"issued"}}}`, 2, ""},
		{"collation", `{"fields":{"number":1},"options":{"collation":{"locale":"en","strength":2}}}`, 2, ""},
		{"text", `{"fields":{"number":"text"}}`, 2, ""},
		{"unique", `{"fields":{"number":1},"options":{"unique":true}}`, 1, ""},
		{"field conflict", `{"fields":{"code":1},"options":{"sparse":true}}`, 0, "code_1"},
		{"base conflict", `{"fields":{"status":1},"options":{"partialFilterExpression":{"status":"issued"}}}`, 0, "status_1"},
		{"declaration conflict", `{"fields":{"client":1},"options":{"partialFilterExpression":{"client":{"$type":"string"}}}},{"fields":{"client":1},"options":{"sparse":true}}`, 0, "client_1"},
		{"explicit conflict", `{"fields":{"client":1},"options":{"name":"same"}},{"fields":{"number":1},"options":{"name":"same"}}`, 0, "same"},
		{"identical", `{"fields":{"number":1},"options":{"name":"same"}},{"fields":{"number":1},"options":{"name":"same"}}`, 1, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spec, err := parseSpec([]byte(`{"name":"invoice","fields":{"client":"string!","number":"string","code":{"unique":true}},"display":"number","statuses":["draft","issued"],"indexes":[`+tc.extra+`]}`), false)
			if err != nil {
				t.Fatal(err)
			}
			m, err := compile("invoice", spec, nil)
			if err != nil {
				t.Fatal(err)
			}
			err = checkIndexes(m)
			if tc.conflict != "" {
				if err == nil || !strings.Contains(err.Error(), tc.conflict) {
					t.Errorf("want %s conflict got %v", tc.conflict, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			// The spec passes through the generated JSON before reaching the adapter.
			var generated schema.Module
			if err = json.Unmarshal(pretty(m), &generated); err != nil {
				t.Fatal(err)
			}
			db, err := store.Open(t.Context(), "sqlite", ":memory:", []application.Module{{Module: generated}})
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			var count int
			var stmt string
			err = db.QueryRow("SELECT count(*),max(sql) FROM sqlite_master WHERE type='index' AND sql LIKE '%number%'").Scan(&count, &stmt)
			if err != nil || count != tc.want {
				t.Errorf("got %d indexes want %d: %v", count, tc.want, err)
			}
			if tc.name == "leading" && strings.Index(stmt, "number") >= strings.Index(stmt, "client") {
				t.Error("compound order lost")
			}
		})
	}
}

func TestNodeBaseIndexes(t *testing.T) {
	for _, lifecycle := range []bool{false, true} {
		var m application.Module
		m.Key = "invoice"
		if lifecycle {
			m.Statuses = []string{"draft", "issued"}
		}
		db, err := store.Open(t.Context(), "sqlite", ":memory:", []application.Module{m})
		if err != nil {
			t.Fatal(err)
		}
		var defs string
		err = db.QueryRow("SELECT coalesce(group_concat(sql), '') FROM sqlite_master WHERE tbl_name='kp_records' AND type='index' AND sql LIKE '%createdAt% DESC%'").Scan(&defs)
		db.Close()
		if err != nil || !strings.Contains(defs, "createdBy") || !strings.Contains(defs, "userId") || !strings.Contains(defs, "isArchived") || strings.Contains(defs, "status") != lifecycle || strings.Contains(defs, "employeeId") {
			t.Errorf("base indexes, lifecycle=%t: %s %v", lifecycle, defs, err)
		}
	}
}
