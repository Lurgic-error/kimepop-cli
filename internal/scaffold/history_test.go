package scaffold

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestTenantNumberAndHistory(t *testing.T) {
	const spec = `{"name":"entry","files":true,"fields":{"name":"string!","document":"document","serial":{"type":"sequence","numbering":{"format":"E-{number}","gapless":true}},"units":"integer!","total":{"type":"decimal","precision":12,"scale":2,"computed":{"op":"multiply","args":["units","units"],"version":1}}}}`
	s, err := parseSpec([]byte(spec), false)
	if err != nil {
		t.Fatal(err)
	}
	m, err := compile("entry", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	mods := []core.Module{{Module: m, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}}
	dir := t.TempDir()
	for _, tenant := range []string{"north", "south"} {
		dbpath := filepath.Join(dir, tenant+".db")
		db, err := store.Open(t.Context(), "sqlite", dbpath, mods, store.WithScope(tenant, "billing"), store.WithOutbox)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		api := assetAPI{t, core.Handler(db, mods, core.Auth{Dev: true}, nil)}
		const root = "/api/v1/entries"
		r := api.json("POST", root, `{"name":"entry","units":2}`, 201)
		if r["serial"] != "E-1" || r["total"] != "4.00" {
			t.Fatal("tenant sequence or arithmetic")
		}
		id := r["entryId"].(string)
		path := root + "/" + id
		files := path + "/files"
		attach := func(contents string) core.Record {
			ref := api.upload(files, "document.txt", contents, 201)
			api.json("PATCH", path, fmt.Sprintf(`{"document":{"fileId":%q,"sha256":%q}}`, ref["fileId"], ref["sha256"]), 200)
			return ref
		}
		first := attach("first")
		second := attach("second")
		if first["fileId"] == second["fileId"] || first["sha256"] == second["sha256"] {
			t.Fatal("version collision")
		}
		if b := api.call("GET", files+"/"+first["fileId"].(string), "", nil, 200).Body.String(); b != "first" {
			t.Fatal("original version changed")
		}
		api.json("PATCH", path, `{"units":3}`, 200)
		rows, err := db.Query("SELECT event FROM kp_audit WHERE module=$1 AND id=$2", "entry", id)
		if err != nil {
			t.Fatal(err)
		}
		var download, replaced, calculated bool
		for rows.Next() {
			var raw []byte
			if err = rows.Scan(&raw); err != nil {
				t.Fatal(err)
			}
			var e core.Event
			if err = json.Unmarshal(raw, &e); err != nil {
				t.Fatal(err)
			}
			if strings.HasSuffix(e.EventName, "FILE_DOWNLOADED") && e.Metadata["fileId"] == first["fileId"] && e.Actor["userId"] != nil && e.OccurredAt != "" {
				download = true
			}
			old, _ := e.Previous["document"].(core.Record)
			now, _ := e.Entity["document"].(core.Record)
			if old["sha256"] == first["sha256"] && now["sha256"] == second["sha256"] {
				replaced = true
			}
			if e.Previous["total"] == "4.00" && e.Entity["total"] == "9.00" {
				detail := e.Previous["metadata"].(core.Record)["calculations"].(core.Record)["total"].(core.Record)
				calculated = detail["result"] == "4.00" && detail["version"] == float64(1)
			}
		}
		if err = rows.Err(); err != nil {
			t.Fatal(err)
		}
		rows.Close()
		if !download || !replaced || !calculated {
			t.Fatalf("download=%t replacement=%t calculation=%t", download, replaced, calculated)
		}
		if other, err := store.Open(t.Context(), "sqlite", dbpath, mods, store.WithScope("other", "billing"), store.WithOutbox); err == nil {
			other.Close()
			t.Fatal("tenant could reuse another sequence")
		}
	}
}
