package scaffold

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestAdminVersionSequence(t *testing.T) {
	api := linkedAPI(t, map[string]string{"product": `{"name":"product","auditTrail":true,"fields":{"name":"string!"}}`})
	base := "/api/v1/products"
	endpoint := base + "/" + api.json("POST", base, `{"name":"Bolt"}`, 201)["productId"].(string)
	api.json("PATCH", endpoint, `{"name":"Washer","version":1}`, 200)
	api.json("PATCH", endpoint, `{"name":"Old","version":1}`, 409)
	api.json("PATCH", endpoint+"/archive", `{"reason":"Inactive","version":1}`, 409)
	api.json("PATCH", endpoint+"/archive", `{"reason":"Inactive","version":2}`, 200)
	api.json("PATCH", endpoint+"/restore", `{"version":2}`, 409)
	api.json("PATCH", endpoint+"/restore", `{"version":3}`, 200)
	api.json("DELETE", endpoint, `{"reason":"Inactive","version":2}`, 409)
	if api.json("GET", endpoint, "", 200)["name"] != "Washer" {
		t.Fatal("a stale edit reached storage")
	}
	// The Go history also includes authorized field changes. Rejected drafts
	// must never reach that history.
	history := api.call("GET", endpoint+"/audit", "", nil, 200)
	var rows struct{ Data []map[string]any }
	if json.Unmarshal(history.Body.Bytes(), &rows) != nil || len(rows.Data) < 2 || strings.Contains(history.Body.String(), `"Old"`) {
		t.Fatal("unexpected history after conflicts")
	}
	api.call("GET", base+"/absent/audit", "", nil, 404)
}

// This fixture creates and upgrades a real service for each CLI. Both
// implementations receive the same authenticated workflow and formula cases.
func TestGeneratedConsoleDomain(t *testing.T) {
	if os.Getenv("KIMEPOP_NODE_PARITY") != "1" {
		t.Skip("requires both generators and the installed SQLite project dependencies")
	}
	cli := filepath.Join(t.TempDir(), "kimepop-go")
	build := exec.CommandContext(t.Context(), "go", "build", "-o", cli, "./cmd/kimepop-go")
	build.Dir = "../.."
	if err := build.Run(); err != nil {
		t.Fatal(err)
	}
	run := exec.CommandContext(t.Context(), "node", "--test", "--test-reporter=./scripts/node-results.cjs", "tests/integration/domain.test.js")
	run.Dir = "../.."
	run.Env = append(os.Environ(), "KIMEPOP_GUI_TEST_GO="+cli, "KIMEPOP_GO="+cli)
	records, err := run.Output()
	if err != nil {
		t.Fatalf("domain fixture failed (%v). Run tests/integration/domain.test.js with both generators enabled", err)
	}
	for _, runtime := range []string{"go", "node"} {
		if !strings.Contains(string(records), `"`+runtime+` generated API enforces domain behavior before and after GUI regeneration"`) {
			t.Fatalf("missing %s live comparison", runtime)
		}
	}
}
