package scaffold

import (
	"fmt"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestManagedReferences(t *testing.T) {
	startProject(t)
	run(t, true, "m", "person", "-f", "name:string!")
	run(t, true, "m", "company", "-f", "name:string!")
	run(t, true, "m", "casefile")
	raw := `{"name":"casefile","files":true,"fields":{"name":"string!","evidence":"file","photo":"image","document":"document","owner":{"type":"polymorphicRef","targets":["person","company"]}}}`
	write(t, "internal/modules/casefile/casefile.spec.json", raw)
	run(t, true, "g")
	run(t, true, "doctor")
	var mods []core.Module
	for _, name := range []string{"person", "company", "casefile"} {
		s, err := parseSpec([]byte(read(t, "internal/modules/"+name+"/"+name+".spec.json")), false)
		if err != nil {
			t.Fatal(err)
		}
		m, err := compile(name, s, map[string]schema.Module{})
		if err != nil {
			t.Fatal(err)
		}
		mods = append(mods, core.Module{Module: m, Authorize: func(_ core.Record, action string, row core.Record) bool {
			return action != "find" || row["name"] != "private"
		}, Validate: func(core.Record) error { return nil }})
	}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, mods, core.Auth{Dev: true}, nil)}
	const root = "/api/v1/casefiles"
	create := func() string {
		return root + "/" + api.json("POST", root, `{"name":"record"}`, 201)["casefileId"].(string)
	}
	path, other := create(), create()
	f := api.upload(path+"/files", "file.txt", "hello", 201)
	id := f["fileId"].(string)
	reference := fmt.Sprintf(`{"evidence":%q}`, id)
	api.json("PATCH", other, reference, 422)
	api.json("PATCH", path, fmt.Sprintf(`{"photo":%q}`, id), 422)
	api.json("PATCH", path, reference, 200)
	api.json("DELETE", path+"/files/"+id, `{"reason":"test"}`, 422)
	doc := func(hash string) string {
		return fmt.Sprintf(`{"evidence":null,"document":{"fileId":%q,"sha256":%q}}`, id, hash)
	}
	api.json("PATCH", path, doc("0000000000000000000000000000000000000000000000000000000000000000"), 422)
	api.json("PATCH", path, doc(f["sha256"].(string)), 200)
	api.json("DELETE", path+"/files/"+id, `{"reason":"test"}`, 422)
	api.json("PATCH", path, `{"document":null}`, 200)
	api.json("DELETE", path+"/files/"+id, `{"reason":"test"}`, 200)
	owner := func(id string) string { return fmt.Sprintf(`{"owner":{"module":"company","id":%q}}`, id) }
	private := api.json("POST", "/api/v1/companies", `{"name":"private"}`, 201)["companyId"].(string)
	api.json("PATCH", path, owner(private), 403)
	company := api.json("POST", "/api/v1/companies", `{"name":"public"}`, 201)["companyId"].(string)
	api.json("PATCH", path, owner(company), 200)
	api.json("PATCH", path, `{"owner":{"module":"casefile","id":"foo"}}`, 400)
	api.json("DELETE", "/api/v1/companies/"+company, `{"reason":"test"}`, 422)
	api.json("PATCH", path, `{"owner":null}`, 200)
	api.json("DELETE", "/api/v1/companies/"+company, `{"reason":"test"}`, 200)
	run(t, false, "m", "unsafe", "-f", "photo:image")
}
