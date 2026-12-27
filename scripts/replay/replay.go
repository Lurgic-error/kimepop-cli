// Package replay runs unchanged Node reference assertions with selected
// dependencies implemented in Go. Only test code imports this package.
package replay

import (
	"bufio"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Run uses private pipes. No request or response values go to the ledger.
func Run(t *testing.T, suite string, call func(string, []any) (any, error)) {
	t.Helper()
	if os.Getenv("KIMEPOP_NODE_PARITY") != "1" {
		t.Skip("set KIMEPOP_NODE_PARITY=1 to replay Node assertions")
	}
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	results := t.TempDir()
	child := exec.CommandContext(t.Context(), "node", "--require", "./scripts/trace-node-assertions.cjs", "--require", "./scripts/replay/adapter.cjs", "tests/"+suite+".test.js")
	child.Dir = root
	child.Env = append(os.Environ(), "KIMEPOP_ASSERTIONS="+results)
	request, send, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer request.Close()
	receive, response, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer response.Close()
	child.ExtraFiles = []*os.File{send, receive}
	var report strings.Builder
	child.Stdout = &report
	child.Stderr = &report
	err = child.Start()
	send.Close()
	receive.Close()
	if err != nil {
		t.Fatal(err)
	}
	encoder := json.NewEncoder(response)
	input := bufio.NewScanner(request)
	input.Buffer(nil, 2<<20)
	n := 0
	for input.Scan() {
		var q struct {
			Method string
			Args   []any
		}
		if err := json.Unmarshal(input.Bytes(), &q); err != nil {
			t.Fatal("invalid replay request")
		}
		data, err := call(q.Method, q.Args)
		out := map[string]any{"value": data}
		if err != nil {
			out["error"] = err.Error()
		}
		if err := encoder.Encode(out); err != nil {
			t.Fatal(err)
		}
		n++
	}
	if err := input.Err(); err != nil {
		t.Fatal(err)
	}
	if err := child.Wait(); err != nil || n == 0 {
		for _, line := range strings.Split(report.String(), "\n") {
			if strings.HasPrefix(line, "✖") || strings.HasPrefix(line, "not ok") || strings.Contains(line, ".test.js:") {
				t.Log(line)
			}
		}
		t.Fatalf("%s replay failed after %d calls: %v", suite, n, err)
	}
	check := exec.Command("node", "scripts/replay/check.cjs", suite, results)
	check.Dir = root
	raw, err := check.CombinedOutput()
	if err != nil {
		t.Fatalf("%s: %v", raw, err)
	}
	t.Logf("%s: %d calls into Go, %s", suite, n, strings.TrimSpace(string(raw)))
}
