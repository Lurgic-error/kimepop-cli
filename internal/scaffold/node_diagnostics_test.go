package scaffold

import (
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"os"
	"strings"
	"testing"
)

func TestNodeWiringDrift(t *testing.T) {
	decisionProject(t)
	run(t, true, "add-iam")
	run(t, true, "add-sub-module", "invoice", "line")
	for _, tc := range []struct{ file, from, to string }{
		{"application/write.go", "tx.Audit(", "ignore("},
		{"application/write.go", "delete(r, name)", "// removed"},
		{"modules/invoice/module_gen.go", "actionApprove", "nil"},
		{"modules/invoice/action_approve.go", "func actionApprove", "func unwired"},
		{"core/auth_http.go", "principalSession(a.auth, r, &q.SessionID)", "nil,nil,nil"},
		{"core/auth_http.go", "&q.SessionID", "nil"},
		{"core/auth_http.go", `"me", "change-password"`, `"me", "extra", "change-password"`},
		{"core/auth_http.go", `operation != "login"`, "true"},
		{"core/auth_http.go", `"logout"`, `"sign-out"`},
		{"modules/registry_gen.go", "m0.Definition()", "// m0.Definition()"},
		{"modules/invoice/line/module_gen.go", "/invoices/lines", "/lines"},
		{"application/write.go", "resolveReferences(", "ignore("},
		{"application/service.go", "a.prefetch(", "ignore("},
		{"application/references.go", "", ""},
		{"application/write.go", "a.guard(", "ignore("},
		{"application/actions.go", "resolveReferences(", "ignore("},
		{"application/write.go", "a.syncCopies(", "ignore("},
		{"application/references.go", "tx.SaveCopies(", "tx.Save("},
	} {
		t.Run(tc.file+"/"+tc.from, func(t *testing.T) {
			path := "internal/" + tc.file
			old := read(t, path)
			defer write(t, path, old)
			if tc.from == "" {
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
			} else {
				if !strings.Contains(old, tc.from) {
					t.Fatalf("no %s", tc.from)
				}
				write(t, path, strings.Replace(old, tc.from, tc.to, 1))
			}
			mustContain(t, run(t, true, "doctor", "--no-exit-code"), "FAIL", path)
		})
	}
	run(t, true, "doctor")
}

func TestNodeProjectChecks(t *testing.T) {
	decisionProject(t)
	run(t, true, "add-sub-module", "invoice", "line", "--statuses", "draft,approved")
	check := func() string { return run(t, true, "doctor", "--no-exit-code") }
	out := run(t, true, "doctor")
	mustContain(t, out, "TODO internal/modules/invoice/action_report.go")
	if strings.Contains(out, "action_approve.go") {
		t.Error("complete declarative action reported unfinished")
	}
	mustContain(t, refused(t, "doctor", "--strict"), "action_report.go")
	const dir = "internal/modules/invoice/"
	write(t, dir+"helper.go", "package module\nfunc helper(){}")
	report := dir + "action_report.go"
	write(t, report, strings.ReplaceAll(read(t, report), "TODO", "Done"))
	if strings.Contains(run(t, true, "doctor"), report) {
		t.Error("completed action flagged")
	}
	if _, err := os.Stat("internal/modules/roles"); !os.IsNotExist(err) {
		t.Error("unexpected roles")
	}
	for _, file := range []string{dir + "README.md", dir + "action_approve.go", "internal/modules/contracts_gen_test.go", openAPIPath, "docs/API.md"} {
		old := read(t, file)
		if err := os.Remove(file); err != nil {
			t.Fatal(err)
		}
		mustContain(t, check(), "FAIL", file)
		write(t, file, old)
	}
	for _, marker := range []string{"ActorSnapshot", "/invoices/lines/{lineId}/status", "/invoices/{invoiceId}/approve", "/invoices/lookup"} {
		old := read(t, openAPIPath)
		if !strings.Contains(old, marker) {
			t.Fatal(marker)
		}
		write(t, openAPIPath, strings.ReplaceAll(old, marker, "removed"))
		mustContain(t, check(), "FAIL", openAPIPath)
		write(t, openAPIPath, old)
	}
	child := dir + "line/line.spec.json"
	old := read(t, child)
	write(t, child, `{"name":"line","fields":{}}`)
	mustContain(t, check(), "parent", "invoice", "upgrade", "manual")
	write(t, child, old)
	run(t, true, "m", "memo", "-f", "client:string")
	mustContain(t, run(t, true, "doctor"), "memo.client", "ref(client)")
	const client = "internal/modules/client/client.spec.json"
	write(t, client, `{"name":"client","actions":["find"],"fields":{"name":"string!"},"statuses":["active","closed"]}`)
	mustContain(t, check(), "FAIL", "client/module_gen.go")
	run(t, true, "g", "client")
	mustContain(t, run(t, true, "doctor"), "invoice.client", "sync", "client")
	hooks := dir + "hooks.go"
	events := dir + "events.go"
	authored := read(t, hooks) + "\n// personal policy\n"
	write(t, hooks, authored)
	eventsData := read(t, events)
	if err := os.Remove(events); err != nil {
		t.Fatal(err)
	}
	run(t, true, "m", "receipt", "-f", "invoice:ref(invoice)!")
	if _, err := os.Stat(events); !os.IsNotExist(err) {
		t.Error("sibling resurrected deleted authored source")
	}
	if read(t, hooks) != authored {
		t.Fatal("authored policy overwritten")
	}
	write(t, events, eventsData)
	if err := os.Mkdir("internal/modules/item", 0755); err != nil {
		t.Fatal(err)
	}
	write(t, "internal/modules/item/item.spec.json", `{"name":"item","actions":["find"],"fields":{}}`)
	run(t, true, "g", "item")
	if strings.Contains(read(t, "internal/modules/item/module_gen.go"), `"POST"`) {
		t.Error("extra action")
	}
	run(t, true, "add-iam")
	write(t, seedPath, `[{"name":"test","permissions":["not:there"]}]`)
	write(t, "docs/API.md", "stale")
	mustContain(t, check(), seedPath, "not:there", "docs/API.md")
}

func TestNodeUpgradeReview(t *testing.T) {
	decisionProject(t)
	mustContain(t, refused(t, "upgrade"), "Git", "--allow-dirty", "outside")
	const path = "internal/modules/invoice/invoice.spec.json"
	spec := read(t, path)
	write(t, path, "{")
	state := read(t, stateFile)
	mustContain(t, refused(t, "upgrade", "--dry-run"), "invoice.spec.json", "preview")
	mustContain(t, refused(t, "upgrade", "--allow-dirty"), "invoice.spec.json", "restore", "uncommitted")
	if read(t, stateFile) != state {
		t.Fatal("failed upgrade changed state")
	}
	write(t, path, spec)
	if err := os.Symlink("../outside", "internal/modules/escape"); err != nil {
		t.Fatal(err)
	}
	mustContain(t, refused(t, "upgrade", "--dry-run"), "symlink")
	if err := os.Remove("internal/modules/escape"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("docs/API.md", "guide"); err != nil {
		t.Fatal(err)
	}
	run(t, true, "upgrade", "--dry-run")
	if s, err := os.Readlink("guide"); err != nil || s != "docs/API.md" {
		t.Fatal("preview followed link")
	}
	run(t, true, "upgrade", "--allow-dirty")
	if out := run(t, true, "upgrade", "--dry-run"); out != "" {
		t.Error("nonempty second plan", out)
	}
}

func TestNodeLegacyDeclarations(t *testing.T) {
	for _, tc := range []struct {
		name, field string
		required    bool
	}{
		{"missing", "", false}, {"optional", `project:{type:"string",required:false},`, false}, {"required", `project:"string!",`, true}, {"object", `project:{ref:"project",index:true,type:"objectId",required:true},`, true}, {"conflict", `project:"objectId(legacyProject)",`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			startProject(t)
			dir := "../old/src/modules/project/"
			if err := os.MkdirAll(dir+"milestone", 0755); err != nil {
				t.Fatal(err)
			}
			write(t, dir+"project.spec.js", `module.exports={name:"project",fields:{primary:"objectId(milestone)"},customActions:{report:{target:"query",uses:["project/milestone"],input:{primary:"string!"}}}};`)
			child := `module.exports={name:"milestone",fields:{` + tc.field + `title:"string!"}};`
			write(t, dir+"milestone/milestone.spec.js", child)
			if tc.name == "conflict" {
				mustContain(t, refused(t, "import-node", "../old"), "parent", "project")
				return
			}
			out := run(t, true, "import-node", "../old")
			if strings.Contains(out, "backfill") != (tc.name == "missing") {
				t.Error("incorrect backfill guidance")
			}
			var s schema.Spec
			if err := loadJSON("internal/modules/project/milestone/milestone.spec.json", &s); err != nil {
				t.Fatal(err)
			}
			f := s.Fields["project"]
			if !f.Parent || f.Required != tc.required || f.Type != "ref" || f.To != "project" || f.Ref != "" || tc.name == "object" && !f.Index {
				t.Errorf("parent %v", f)
			}
			if read(t, dir+"milestone/milestone.spec.js") != child {
				t.Error("changed source")
			}
			if err := loadJSON("internal/modules/project/project.spec.json", &s); err != nil {
				t.Fatal(err)
			}
			if s.Fields["primary"].To != "project/milestone" || s.CustomActions["report"].Input["primary"].Type != "string" {
				t.Error("confused declaration with action input")
			}
			run(t, true, "doctor")
		})
	}
	p := project{specs: map[string]schema.Spec{"task": {Name: "task", Statuses: []string{"open"}, Actions: strings.Fields("find list create update archive restore delete")}}, pending: map[string]bool{"task": true}, seed: []byte(`[{"name":"editor","permissions":["task:update"]},{"name":"root","permissions":["*"]},{"name":"owner","permissions":["task:*"]}]`)}
	var out strings.Builder
	if err := p.migrateDeclarations(t.TempDir(), &out); err != nil {
		t.Fatal(err)
	}
	mustContain(t, out.String(), "editor", "task:changeStatus")
	if strings.Contains(out.String(), "root") || strings.Contains(out.String(), "owner") {
		t.Error("false role warning")
	}
	out.Reset()
	if err := p.migrateDeclarations(t.TempDir(), &out); err != nil || out.Len() != 0 {
		t.Error("non-idempotent migration")
	}
}
