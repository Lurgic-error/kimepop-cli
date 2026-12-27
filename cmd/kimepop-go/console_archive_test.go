package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// The native GUI and build-design use the running binary to generate the
// issuer. Invoke the real main package in a clean checkout with a local CLI.
func TestConsoleWorkspaceArchive(t *testing.T) {
	if os.Getenv("KIMEPOP_NODE_PARITY") != "1" {
		t.Skip("set KIMEPOP_NODE_PARITY=1 after installing local Node dependencies")
	}
	dir := t.TempDir()
	binary := filepath.Join(dir, "kimepop-go")
	cli, err := filepath.Abs("../../bin/cli.js")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("KIMEPOP_NODE_CLI", cli)
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Minute)
	defer cancel()
	if out, err := exec.CommandContext(ctx, "go", "build", "-o", binary, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, out)
	}
	server := exec.CommandContext(ctx, binary, "gui", "--designer", "--port", "0")
	server.Dir = dir
	stdout, err := server.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = server.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cancel(); _ = server.Wait() }()
	line, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	origin := strings.TrimSpace(strings.TrimPrefix(line, "Kimepop project builder  "))
	if !strings.HasPrefix(origin, "http://127.0.0.1:") {
		t.Fatal("unexpected console address")
	}
	client := http.Client{Transport: &http.Transport{}}
	defer client.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, "GET", origin+"/", nil)
	if err != nil {
		t.Fatal(err)
	}
	page, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	html, err := io.ReadAll(page.Body)
	page.Body.Close()
	if err != nil || page.StatusCode != 200 || page.Header.Get("Content-Security-Policy") == "" || !bytes.Contains(html, []byte("Kimepop")) {
		t.Fatal("missing isolated editor page")
	}

	send := func(source, body string, want int) []byte {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, "POST", origin+"/generate", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Origin", source)
		req.Header.Set("Content-Type", "application/json")
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		data, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != want || res.Header.Get("Content-Security-Policy") == "" {
			t.Fatalf("archive status %d, expected %d, read: %v", res.StatusCode, want, err)
		}
		if want == 200 && res.Header.Get("Content-Type") != "application/zip" {
			t.Fatal("expected zip")
		}
		return data
	}
	const draft = `{"name":"demo","runtime":"node","database":"sqlite","iam":"standalone","iamRuntime":"go","modules":[{"name":"product","fields":"name:string!"},{"name":"supplier","service":"vendors","fields":"name:string!","behavior":{"permissions":{"update":"directory:edit"},"customActions":{"requestReview":{"builtin":"publish","target":"collection","from":[],"to":[],"event":"REVIEW_REQUESTED","path":"request-review","method":"POST","permission":"directory:submit"}}}}]}`
	for _, bad := range []string{"", "https://invalid.example"} {
		send(bad, draft, 403)
	}
	for _, bad := range []string{`""`, `"node"`, `null`, `123`} {
		send(origin, strings.Replace(draft, `"iamRuntime":"go"`, `"iamRuntime":`+bad, 1), 400)
	}
	for _, bad := range []string{"../demo", "auth", "roles", "sessions"} {
		send(origin, strings.Replace(draft, "product", bad, 1), 400)
	}
	for _, bad := range []string{"none", "embedded"} {
		send(origin, strings.Replace(draft, "standalone", bad, 1), 400)
	}
	send(origin, strings.Replace(draft, `"runtime":"node"`, `"runtime":"go"`, 1), 400)
	verifyConsoleArchive(t, send(origin, draft, 200))
	const goPlan = `{"name":"demo","runtime":"go","database":"sqlite","iam":"standalone","modules":[{"name":"product","fields":"name:string!","options":{"name":{"minLength":3}}},{"name":"supplier","service":"vendors","fields":"name:string!"}]}`
	data := send(origin, goPlan, 200)
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	for name, fragment := range map[string]string{
		"demo/services/demo/internal/modules/product/product.spec.json":      `"minLength": 3`,
		"demo/services/vendors/internal/modules/supplier/supplier.spec.json": `"supplier"`,
		"demo/services/identity/.kimepop/consumer-permissions.json":          `"product:read"`,
		"demo/services/identity/internal/modules/roles/permissions.json":     `"supplier:create"`,
	} {
		raw, err := fs.ReadFile(archive, name)
		if err != nil || !bytes.Contains(raw, []byte(fragment)) {
			t.Fatalf("missing %s in %s: %v", fragment, name, err)
		}
	}
	// A different issuer runtime and database must never affect consumers.
	nodeIAM := strings.Replace(goPlan, `"iam":"standalone"`, `"iam":"standalone","iamRuntime":"node","iamDatabase":"mysql"`, 1)
	send(origin, strings.Replace(nodeIAM, "standalone", "embedded", 1), 400)
	data = send(origin, nodeIAM, 200)
	archive, err = zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	for _, service := range []string{"demo", "vendors"} {
		parent := "demo/services/" + service + "/"
		config, err := fs.ReadFile(archive, parent+"kimepop.json")
		if err != nil || !bytes.Contains(config, []byte(`"sqlite"`)) {
			t.Errorf("unexpected database for consumer %s: %v", service, err)
		}
		if _, err := fs.Stat(archive, parent+"internal/modules/users"); err == nil {
			t.Errorf("consumer %s unexpectedly contains IAM", service)
		}
	}
	const issuer = "demo/services/identity/"
	var consumerGrants []string
	var pkg struct{ Kimepop struct{ Database string } }
	config, err := fs.ReadFile(archive, issuer+"package.json")
	if err != nil || json.Unmarshal(config, &pkg) != nil || pkg.Kimepop.Database != "mysql" {
		t.Fatalf("unexpected standalone Node.js issuer database: %v", err)
	}
	names, err := fs.ReadFile(archive, issuer+".kimepop/consumer-permissions.json")
	if err != nil || json.Unmarshal(names, &consumerGrants) != nil ||
		!slices.Contains(consumerGrants, "product:read") || !slices.Contains(consumerGrants, "supplier:create") ||
		len(slices.Compact(slices.Sorted(slices.Values(consumerGrants)))) != len(consumerGrants) {
		t.Fatalf("incorrect standalone permissions: %v", err)
	}
	permissions, err := fs.ReadFile(archive, issuer+"src/modules/roles/_generated/permissions.registry.js")
	if err != nil {
		t.Fatal(err)
	}
	for _, grant := range consumerGrants {
		if !bytes.Contains(permissions, []byte(`"`+grant+`"`)) {
			t.Errorf("Node.js issuer did not register %s", grant)
		}
	}
	const embedded = `{"name":"demo","runtime":"go","database":"sqlite","iam":"embedded","modules":[{"name":"product","fields":"name:string!"}]}`
	send(origin, strings.Replace(embedded, "product", "sessions", 1), 400)
	data = send(origin, embedded, 200)
	archive, err = zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fs.Stat(archive, "demo/internal/modules/roles/permissions.json"); err != nil {
		t.Fatal(err)
	}

	// The companion accepts a saved editor design with typed field rows.
	input := strings.ReplaceAll(draft, `"fields":"name:string!"`, `"domain":"","statuses":[],"fields":[{"name":"name","type":"string","arg":"","required":true,"array":false}]`)
	input = strings.Replace(input, `"name":"demo"`, `"version":1,"enterprise":false,"nodeDatabase":"sqlite","name":"demo"`, 1)
	run := func(raw string, want bool) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, "input.json"), []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		cmd := exec.CommandContext(ctx, binary, "build-design", "input.json")
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); (err == nil) != want {
			t.Fatalf("build-design: %v %s", err, out)
		}
	}
	crossReference := strings.Replace(input, `"name":"name","type":"string","arg":""`, `"name":"vendor","type":"ref","arg":"supplier"`, 1)
	run(crossReference, false)
	run(strings.Replace(input, "standalone", "embedded", 1), false)
	run(strings.Replace(input, "demo", "../escape", 1), false)
	run(input, true)
	file := filepath.Join(dir, "demo.zip")
	data, err = os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	verifyConsoleArchive(t, data)
	run(input, false)
	if after, err := os.ReadFile(file); err != nil || !bytes.Equal(data, after) {
		t.Fatal("overwrite altered archive")
	}
}

func verifyConsoleArchive(t *testing.T, data []byte) {
	t.Helper()
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range z.File {
		if !strings.HasPrefix(f.Name, "demo/") || strings.Contains(f.Name, "..") {
			t.Fatal("unsafe archive entry")
		}
	}
	read := func(name string) []byte {
		t.Helper()
		raw, err := fs.ReadFile(z, "demo/"+name)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	var services struct {
		Services []struct {
			Name, Runtime, Database string
			Identity                bool
		}
	}
	if err = json.Unmarshal(read("services.json"), &services); err != nil || len(services.Services) != 3 {
		t.Fatal("missing services")
	}
	for i, name := range []string{"demo", "vendors", "identity"} {
		s := services.Services[i]
		if s.Name != name || s.Database != "sqlite" || s.Identity != (i == 2) || s.Runtime != []string{"node", "node", "go"}[i] {
			t.Fatal("unexpected service placement", s)
		}
	}
	const issuer = "services/identity/"
	read(issuer + "go.mod")
	read(issuer + "internal/modules/users/user.spec.json")
	var grants, registry []string
	if json.Unmarshal(read(issuer+".kimepop/consumer-permissions.json"), &grants) != nil || json.Unmarshal(read(issuer+"internal/modules/roles/permissions.json"), &registry) != nil {
		t.Fatal("bad permission registry")
	}
	expected := map[string]bool{}
	for service, module := range map[string]string{"demo": "product", "vendors": "supplier"} {
		base := "services/" + service + "/src/modules/" + module + "/"
		read(base + module + ".spec.js")
		for _, row := range strings.Split(string(read(base+"docs/API.md")), "\n") {
			cells := strings.Split(row, "|")
			if len(cells) > 3 && slices.Contains([]string{"GET", "POST", "PATCH", "PUT", "DELETE"}, strings.TrimSpace(cells[1])) {
				expected[strings.Trim(cells[3], " \x60")] = true
			}
		}
	}
	if !slices.Equal(grants, slices.Sorted(maps.Keys(expected))) {
		t.Fatalf("consumer grant mismatch: %v %v", grants, expected)
	}
	for _, name := range []string{"product:create", "supplier:read", "directory:edit", "directory:submit"} {
		if !expected[name] {
			t.Fatal("missing grant", name)
		}
	}
	for _, name := range grants {
		if strings.Contains(name, "*") || !slices.Contains(registry, name) {
			t.Fatal("invalid IAM grant", name)
		}
	}
}
