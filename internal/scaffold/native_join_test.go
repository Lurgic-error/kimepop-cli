package scaffold

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
)

const nativeTeam = `{"name":"team","storage":"relational","fields":{"name":"string!","note":"string"},"relations":{"members":{"module":"member","via":"team","fields":["name"],"limit":1}}}`
const nativeMember = `{"name":"member","storage":"relational","fields":{"name":"string!","team":{"type":"ref","to":"team"}},"relations":{"club":{"module":"team","via":"team","forward":true,"fields":["name"]}}}`

func TestNativeForwardExpansion(t *testing.T) {
	api := linkedAPI(t, map[string]string{"team": nativeTeam, "member": nativeMember})
	team := func(name string) string {
		return api.json("POST", "/api/v1/teams", fmt.Sprintf(`{"name":%q,"note":"omitted"}`, name), 201)["teamId"].(string)
	}
	id, hidden := team("North"), team("private")
	for name, key := range map[string]string{"a": id, "b": id, "c": hidden} {
		api.json("POST", "/api/v1/members", fmt.Sprintf(`{"name":%q,"team":%q}`, name, key), 201)
	}
	api.json("POST", "/api/v1/members", `{"name":"d"}`, 201)
	w := api.call("GET", "/api/v1/members?expand=club&sort=name", "application/json", nil, 200)
	var response struct{ Data []core.Record }
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || len(response.Data) != 4 || strings.Contains(w.Body.String(), "omitted") || strings.Contains(w.Body.String(), "private") {
		t.Fatalf("unexpected projection or page %v", err)
	}
	for i, row := range response.Data {
		group := row["relations"].(core.Record)["club"].(core.Record)
		want := 0
		if i < 2 {
			want = 1
		}
		items := group["items"].([]any)
		if group["count"] != float64(want) || len(items) != want {
			t.Fatal("wrong authorized count", i)
		}
		if want == 1 {
			item := items[0].(core.Record)
			if len(item) != 2 || item["teamId"] != id || item["name"] != "North" {
				t.Fatal("incorrect joined row")
			}
		}
	}
	row := api.json("GET", "/api/v1/teams/"+id+"?expand=members", "", 200)
	group := row["relations"].(core.Record)["members"].(core.Record)
	if group["count"] != 2.0 || len(group["items"].([]any)) != 1 {
		t.Fatal("reverse limit or count")
	}
	path := "/api/v1/members/" + response.Data[0]["memberId"].(string)
	api.json("GET", path+"?expand=club,club", "", 400)
	api.json("GET", path+"?expand=team", "", 400)
	api.json("PATCH", "/api/v1/teams/"+id+"/archive", `{"reason":"retired"}`, 200)
	if x := api.json("GET", path+"?expand=club", "", 200)["relations"].(core.Record)["club"].(core.Record); x["count"] != 0.0 {
		t.Fatal("archived target exposed")
	}
}

func TestNativeJoinGeneration(t *testing.T) {
	fixture := read(t, "testdata/native_join_test.go")
	startProject(t)
	run(t, true, "m", "team", "-f", "name:string!,note:string", "--module-options", `{"storage":"relational"}`)
	const options = `{"storage":"relational","queryPolicy":{"fields":["name","team"]},"relations":{"club":{"module":"team","via":"team","forward":true,"fields":["name"]}}}`
	for _, bad := range []string{
		strings.Replace(options, `"via":"team"`, `"via":"name"`, 1),
		strings.Replace(options, `"forward":true`, `"forward":true,"limit":2`, 1),
		strings.Replace(options, `"storage":"relational"`, `"storage":"document"`, 1),
		strings.Replace(options, `"fields":["name"]`, `"fields":["unknown"]`, 1),
	} {
		run(t, false, "m", "member", "-f", "name:string!,team:ref(team)", "--module-options", bad)
	}
	run(t, true, "m", "member", "-f", "name:string!,team:ref(team)", "--module-options", options)
	run(t, true, "doctor")
	mustContain(t, read(t, "internal/modules/member/module_gen.go"), "schema.Relation{Forward:")
	mustContain(t, read(t, "internal/modules/openapi.json"), "x-kimepop-relations", `"forward": true`)
	mustContain(t, read(t, "docs/API.md"), "?expand=club")
	if testing.Short() {
		return
	}
	write(t, "native_join_test.go", fixture)
	const hooks = "internal/modules/member/hooks.go"
	authored := read(t, hooks) + "\n// Local review rule.\n"
	write(t, hooks, authored)
	check := func() {
		t.Helper()
		run(t, true, "doctor")
		runQualityTests(t, ".", "")
		if read(t, hooks) != authored {
			t.Fatal("changed authored hooks")
		}
	}
	check()
	// Simulate the previous generator's schema reader with no forward flag.
	const schemaPath = "internal/schema/schema.go"
	current := read(t, schemaPath)
	var old strings.Builder
	for line := range strings.Lines(current) {
		if !strings.Contains(line, `json:"forward,omitempty"`) {
			old.WriteString(line)
		}
	}
	if current == old.String() {
		t.Fatal("legacy schema fixture unchanged")
	}
	write(t, schemaPath, old.String())
	run(t, true, "upgrade", "--dry-run")
	if read(t, schemaPath) != old.String() {
		t.Fatal("preview wrote schema")
	}
	run(t, true, "upgrade", "--allow-dirty")
	run(t, true, "g")
	check()
	if output := run(t, true, "g"); output != "" {
		t.Fatal("unstable regeneration")
	}
}
