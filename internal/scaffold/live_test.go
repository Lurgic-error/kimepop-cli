package scaffold

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Exercise the same HTTP lifecycle against real generated Express/Mongoose
// routes and the corresponding imported Go API. Compare full JSON responses
// apart from storage internals, generated IDs and wall-clock values.
func TestLiveNodeHTTP(t *testing.T) {
	if os.Getenv("KIMEPOP_NODE_PARITY") != "1" {
		t.Skip("requires the Node reference and mongod")
	}
	compareLiveNodeHTTP(t, "postgres")
}

func compareLiveNodeHTTP(t *testing.T, engine string) {
	type obj = map[string]any
	steps := [][]any{
		{"GET", ""}, {"POST", "", obj{}}, {"POST", "", obj{"name": "Frame", "quantity": 3,
			"cost":    obj{"amount": "9007199254740993.17", "currency": "TZS"},
			"points":  []obj{{"latitude": -6, "longitude": 35}},
			"profile": obj{"start": "2024-02-29", "rating": "95.00"}}},
		{"GET", "/@"}, {"GET", "?sort=name&limit=1"}, {"GET", "/lookup?q=Fr"}, {"GET", "/lookup?ids=@,missing,@"},
		{"PATCH", "/@", obj{}}, {"PATCH", "/@", obj{"quantity": 4}}, {"PATCH", "/@", obj{"status": "active"}},
		{"PATCH", "/@/status", obj{"status": "bad"}}, {"PATCH", "/@/status", obj{"status": "active", "reason": "ready"}},
		{"PATCH", "/@/archive", obj{}}, {"PATCH", "/@/archive", obj{"reason": "closed"}},
		{"GET", "/@"}, {"GET", ""}, {"GET", "?includeArchived=true"}, {"GET", "/lookup?ids=@"},
		{"PATCH", "/@", obj{"quantity": 9}}, {"PATCH", "/@/status", obj{"status": "active"}}, {"PATCH", "/@/archive", obj{"reason": "again"}}, {"PATCH", "/@/status", obj{"status": "approved"}}, {"PATCH", "/@/restore", obj{}},
		{"PATCH", "/@/restore", obj{}}, {"PATCH", "/@/status", obj{"status": "draft"}}, {"DELETE", "/@", obj{}}, {"DELETE", "/@", obj{"reason": "cleanup"}},
		{"GET", "/@"}, {"GET", "/missing"}, {"GET", "/lookup"}, {"GET", "?sort=unknown"},
		{"GET", "/lookup?q="}, {"GET", "/lookup?ids="}, {"GET", "/lookup?q=x&ids=@"},
		{"POST", "/bulk", obj{}}, {"POST", "/bulk", obj{"items": []obj{{"name": "One"}, {"name": "Two"}}}},
		{"GET", "?sort=name"}, {"PATCH", "/bulk", obj{"items": []obj{}}}, {"PATCH", "/bulk/archive", obj{"ids": []string{}}}, {"PATCH", "/bulk/restore", obj{"ids": []string{}}}, {"DELETE", "/bulk", obj{"ids": []string{}}},
		{"POST", "", obj{"name": "  Bulk  "}}, {"PATCH", "/bulk", obj{"items": []obj{{"widgetId": "@", "quantity": 8}}}},
		{"GET", "/@"}, {"PATCH", "/bulk/archive", obj{"ids": []string{"@"}, "reason": "closed"}},
		{"PATCH", "/bulk/restore", obj{"ids": []string{"@"}}}, {"DELETE", "/bulk", obj{"ids": []string{"@"}, "reason": "cleanup"}},
		{"GET", "/@"}, {"POST", "", obj{"name": ""}}, {"POST", "", obj{"name": "   "}},
		{"GET", "?page=0&limit=-1&sort=name"}, {"GET", "/lookup?q=One"}, {"GET", "/lookup?q=one"},
		{"PATCH", "/missing", obj{"name": "none"}}, {"DELETE", "/missing", obj{"reason": "cleanup"}},
		{"POST", "", obj{"name": "Round", "transient": "new", "locked": "held", "server": "blocked", "extra": "ignore"}},
		{"POST", "", obj{"name": "Test", "locked": "held"}},
		{"PATCH", "/@", obj{"widgetId": "wrong", "quantity": "4.5"}},
		{"PATCH", "/@", obj{"transient": "ignored", "name": "New"}},
		{"PATCH", "/@", obj{"locked": "attempt"}},
		{"PATCH", "/@", obj{"server": "attempt", "unknown": true, "quantity": 6}},
		{"PATCH", "/@/status", obj{"widgetId": "wrong", "status": "active"}},
		{"PATCH", "/@/archive", obj{"widgetId": "wrong", "reason": "closed"}},
		{"PATCH", "/@/restore", obj{"widgetId": "wrong"}},
		{"DELETE", "/@", obj{"widgetId": "wrong", "reason": "gone"}},
		{"POST", "", obj{"name": "ref", "related": "missing"}},
		{"POST", "/bulk", obj{"items": []obj{{"name": "ok"}, {"name": "bad", "related": "missing"}}}},
		{"POST", "", obj{"name": "Array", "dates": []string{"2026-01-01", "2026-03-02T10:00:00Z"}, "flags": []string{"true", "false"}}},
		{"PATCH", "/@/approve", obj{"reason": "  ready  "}},
		{"PATCH", "/@/approve", obj{"reason": "again"}},
		{"GET", "/@"},
		{"POST", "", obj{"name": "invalid", "related": 7}},
		{"POST", "", obj{"name": "invalid", "related": []string{"one"}}},
		{"POST", "/bulk", obj{"items": []obj{{"name": "valid"}, {"name": "bad", "related": 7}}}},
		{"GET", "/lookup?ids=@,missing,@"}, {"GET", "/lookup?ids=@&ids=missing"},
		{"GET", "/lookup?q=%20%20"}, {"GET", "/lookup?limit=0"}, {"GET", "/lookup?limit=101"}, {"GET", "/lookup?limit=2.5"},
		{"GET", "/lookup?ids=,,,"},
		{"GET", "?page=bad&limit=bad&sort=name"}, {"GET", "?limit=1000&sort=name"}, {"GET", "?sort=-name,quantity"},
		{"POST", "/bulk", obj{"items": []obj{{"name": ""}, {"name": " "}}}},
		{"PATCH", "/bulk", obj{"items": []obj{{"widgetId": "missing", "name": "absent"}}}},
		{"PATCH", "/bulk/archive", obj{"ids": []string{"missing"}, "reason": "check"}},
		{"PATCH", "/bulk/restore", obj{"ids": []string{"missing"}}},
		{"DELETE", "/bulk", obj{"ids": []string{"missing"}, "reason": "check"}},
		{"PATCH", "/@/approve", obj{}}, {"POST", "", obj{"name": "valid", "quantity": "1e2"}},
		{"GET", "?sort=name&limit=2e0&page=2"},
		{"GET", "?status=missing"}, {"POST", "", obj{"name": "lamp", "quantity": "invalid"}},
		{"GET", "/estimate?amount=1e2&enabled=false&flags=false&flags=true"},
		{"GET", "/estimate?labels=a%2Cb&labels=c"},
		{"GET", "/estimate?enabled=1", nil, "legacy"},
		{"GET", "/estimate?flags=true&flags=F", nil, "legacy"},
		// Faster paging must return the exact same authorized rows and navigation.
		{"GET", "?sort=name&limit=1", nil, "no-total"},
		{"GET", "?sort=name&limit=1&page=2", nil, "no-total"},
		{"GET", "?name=no-such-widget&limit=2", nil, "no-total"},
		// Cases where Node accepts ambiguous or lossy inputs go last. Assert
		// both outcomes separately so a divergence cannot hide a later mismatch.
		{"GET", "/lookup?q=a&q=b", nil, "reject"},
		{"GET", "?page=1.5&limit=1.5&sort=name", nil, "reject"},
		{"GET", "?name=One&name=Two&sort=name", nil, "reject"},
		{"GET", "?isArchived=wrong&sort=name", nil, "reject"},
		{"GET", "?includeArchived=maybe&sort=name", nil, "reject"},
		{"GET", "?sort=name&sort=-name", nil, "reject"},
		{"POST", "", obj{"name": "null", "quantity": nil}, "legacy"},
		{"POST", "", obj{"name": "spaces", "quantity": "  "}, "legacy"},
		{"POST", "", obj{"name": "bool", "quantity": false}, "legacy"},
		{"POST", "", obj{"name": "coercion", "quantity": true, "flags": []any{"bad", 1, nil, "true", true}, "dates": []any{nil, 0}}, "legacy"},
		{"POST", "", obj{"name": "flags", "flags": []any{"bad"}}, "legacy"},
		{"POST", "", obj{"name": "epoch", "dates": []any{0}}, "legacy"},
		{"POST", "", obj{"name": "hex", "quantity": "0x10"}, "reject"},
	}
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	dbTest := read(t, "testdata/db_test.go")
	liveTest := read(t, "testdata/live_test.go")
	if engine == "postgres" {
		opener := read(t, "testdata/live_default_test.go")
		startProject(t)
		run(t, true, "extension", "install", "adapters")
		write(t, "live_default_test.go", opener)
	} else {
		dbTest = read(t, "testdata/documentdb_test.go")
		t.Chdir(t.TempDir())
		run(t, true, "new", "inventory", "--db", engine)
		t.Chdir("inventory")
	}
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("node", filepath.Join(root, "internal/scaffold/testdata/requests.cjs"), filepath.Dir(cwd))
	cmd.Env = append(os.Environ(), "NODE_PATH="+filepath.Join(root, "node_modules"))
	// Never forward the native database credentials to the Node fixture.
	cmd.Env = append(cmd.Env, "KIMEPOP_TEST_SQLSERVER=", "KIMEPOP_TEST_ORACLE=", "DATABASE_URL=")
	// Current Node validators preserve null and reject invalid scalar shapes.
	// Obtain full responses for the historical casts separately, using valid
	// payloads against the same real Node API. Only legacy Go uses these eight.
	reference := append(steps,
		[]any{"GET", "/estimate?enabled=false"},
		[]any{"GET", "/estimate?flags=true&flags=false"},
		[]any{"POST", "", obj{"name": "null", "quantity": 0}},
		[]any{"POST", "", obj{"name": "spaces", "quantity": 0}},
		[]any{"POST", "", obj{"name": "bool", "quantity": 0}},
		[]any{"POST", "", obj{"name": "coercion", "quantity": 1, "flags": []bool{false, false, false, true, true}, "dates": []string{"1970-01-01T00:00:00.000Z", "1970-01-01T00:00:00.000Z"}}},
		[]any{"POST", "", obj{"name": "flags", "flags": []bool{false}}},
		[]any{"POST", "", obj{"name": "epoch", "dates": []string{"1970-01-01T00:00:00.000Z"}}},
	)
	cmd.Stdin = bytes.NewReader(pretty(reference))
	raw, err := cmd.Output()
	if err != nil {
		t.Fatalf("reference: %v: %s", err, cmdErr(err))
	}
	if !json.Valid(raw) {
		t.Fatal("invalid Node reference output")
	}
	run(t, true, "import-node", "../reference")
	if engine != "postgres" {
		t.Setenv("DATABASE_URL", os.Getenv("KIMEPOP_TEST_"+strings.ToUpper(engine)))
		run(t, true, "migrate", "apply")
		run(t, true, "migrate", "verify")
	}
	const queryHook = "internal/modules/widget/action_estimate.go"
	write(t, queryHook, strings.Replace(read(t, queryHook), `return core.Reject("This command requires an implementation.")`, "ctx.Data=ctx.Input; return nil", 1))
	write(t, "db_test.go", dbTest)
	write(t, "live_test.go", liveTest)
	write(t, "steps.json", string(pretty(steps)))
	write(t, "expected.json", string(raw))
	// Independent databases prevent the compatibility writes from affecting
	// the strict baseline. Both runs consume the same unmodified Node output.
	for _, profile := range []string{"", "widget"} {
		suite := exec.Command("go", "test", "-count=1", "-v", ".")
		suite.Env = append(os.Environ(), "KIMEPOP_NODE_COMPAT_MODULES="+profile)
		out, err := suite.CombinedOutput()
		if err != nil {
			t.Fatalf("generated service: %v\n%s", err, out)
		}
		for _, line := range strings.Split(string(out), "\n") {
			if strings.Contains(line, "compared ") || strings.Contains(line, "--- SKIP") {
				t.Log(line)
			}
		}
	}
}
func cmdErr(err error) []byte {
	if e, ok := err.(*exec.ExitError); ok {
		return e.Stderr
	}
	return nil
}
