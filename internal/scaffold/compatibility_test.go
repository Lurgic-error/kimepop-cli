package scaffold

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// The Go suite runs without Node. Opt in to compare both actual generators
// when the repository's JavaScript dependencies are installed.
func TestNodeCompatibility(t *testing.T) {
	if os.Getenv("KIMEPOP_NODE_PARITY") != "1" {
		t.Skip("set KIMEPOP_NODE_PARITY=1 to run the Node CLI")
	}
	cli, err := filepath.Abs("../../bin/cli.js")
	if err != nil {
		t.Fatal(err)
	}
	startProject(t)
	node := func(cwd string, args ...string) {
		t.Helper()
		cmd := exec.Command("node", append([]string{cli}, args...)...)
		cmd.Dir = cwd
		if b, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, b)
		}
	}
	node("..", "new", "original")
	node("../original", "add-iam")
	node("../original", "m", "person", "-f", "fullName:string!,address:string!")
	node("../original", "m", "asset", "-f", "name:string!,owner:ref(person)!,value:number", "--statuses", "draft,active,archived")
	node("../original", "add-sub-module", "asset", "repair", "-f", "description:text!")
	// Extend the Node-generated spec and let the Node CLI derive all three
	// action contracts independently before importing the same declarations.
	file := "../original/src/modules/asset/asset.spec.js"
	spec := read(t, file)
	end := strings.LastIndex(spec, "}")
	if end < 0 {
		t.Fatal("missing asset declaration")
	}
	write(t, file, spec[:end]+`, "customActions":{
 "activate":{"method":"PATCH","path":"activate","from":["draft"],"to":"active","event":"ACTIVATED"},
 "dispatch":{"target":"collection","path":"dispatch","uses":["person"],"transaction":true,"event":"DISPATCHED"},
 "eligible":{"target":"query","path":"eligible","uses":["person"]}
 }`+spec[end:])
	node("../original", "generate")
	run(t, true, "import-node", "../original")
	run(t, true, "doctor")
	var api struct {
		Paths map[string]map[string]struct {
			Permission string `json:"x-permission"`
		}
	}
	if err := json.Unmarshal([]byte(read(t, "internal/modules/openapi.json")), &api); err != nil {
		t.Fatal(err)
	}
	routes := regexp.MustCompile("(?m)^\\| (GET|PATCH|POST|DELETE) \\| `([^`]+)` \\| `([^`]+)`")
	n := 0
	for _, key := range []string{"users", "roles", "sessions", "asset", "person", "asset/repair"} {
		doc := read(t, "../original/src/modules/"+key+"/docs/API.md")
		for _, row := range routes.FindAllStringSubmatch(doc, -1) {
			n++
			if got := api.Paths[row[2]][strings.ToLower(row[1])].Permission; got != row[3] {
				t.Errorf("%s %s: Go %q, Node %q", row[1], row[2], got, row[3])
			}
			delete(api.Paths[row[2]], strings.ToLower(row[1]))
		}
	}
	// Auth handlers have a separate reference and exercise their own HTTP tests.
	for path, methods := range api.Paths {
		if strings.HasPrefix(path, "/api/v1/auth/") {
			continue
		}
		for method := range methods {
			t.Errorf("extra Go route %s %s", method, path)
		}
	}
	if n < 63 {
		t.Fatalf("only %d reference routes compared", n)
	}
	t.Logf("compared %d routes and permissions", n)
	cmd := exec.Command("go", "test", "./...")
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, b)
	}
}

func TestPreserveDisplayOrder(t *testing.T) {
	startProject(t)
	run(t, true, "m", "staff", "--plural", "staffMembers")
	write(t, "internal/modules/staff/staff.spec.json", `{"name":"staff","plural":"staffMembers","fields":{"name":"string!","address":"string!"}}`)
	run(t, true, "g")
	if !strings.Contains(read(t, "docs/API.md"), "Display fields name.") {
		t.Fatal("display must use first declared required string")
	}
}

func TestImportRejectsExecutableCode(t *testing.T) {
	startProject(t)
	if err := os.MkdirAll("../node/src/modules/a", 0755); err != nil {
		t.Fatal(err)
	}
	write(t, "../node/src/modules/a/a.spec.js", `module.exports = {name:"a",fields: getFields()};`)
	run(t, false, "import-node", "../node")
	run(t, true, "doctor")
}

func TestConfigWithDocumentation(t *testing.T) {
	startProject(t)
	if err := os.MkdirAll("../node/src/modules/a", 0755); err != nil {
		t.Fatal(err)
	}
	write(t, "../node/src/modules/a/a.spec.js", `module.exports = {name:"a",fields:{url:{type:'string',example:"https://example.org/a/*x*/"}}};`)
	write(t, "../node/kimepop.config.js", `module.exports={/** a / b */actor:{}};`)
	run(t, true, "import-node", "../node")
	if !strings.Contains(read(t, "internal/modules/openapi.json"), "https://example.org/a/*x*/") {
		t.Fatal("string unexpectedly modified")
	}
}
