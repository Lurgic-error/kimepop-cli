package scaffold

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestRegisterCommands(t *testing.T) {
	registerFixture(t)
	// Workflow IDs and role names are opaque. A service without transfers
	// shouldn't need a broker library.
	run(t, true, "workspace", "import", ".", "spec")
	run(t, true, "workspace", "spec/workspace.json", "out")
	t.Chdir("out/services/helpdesk")
	mustContain(t, read(t, "internal/application/workflow/policy_gen.go"), "T1", "Reader", "view")
	mustContain(t, read(t, "internal/application/workflow/acceptance_gen_test.go"), "T1")
	mustContain(t, read(t, "internal/adapters/commands/schema.sql"), "command_receipt", "command_audit", "delivery_outbox")
	if strings.Contains(read(t, "go.mod"), "nats.go") {
		t.Fatal("unexpected broker dependency")
	}
	t.Setenv("GOWORK", "off")
	if b, err := exec.Command("go", "test", "./internal/application/workflow", "./internal/adapters/commands").CombinedOutput(); err != nil {
		t.Fatalf("%v %.1300s", err, b)
	}
}

func TestRegisterDeliveryBoundaries(t *testing.T) {
	registerFixture(t)
	if err := os.Remove("contracts/internal.json"); err != nil {
		t.Fatal(err)
	}
	write(t, "registers/Services.csv", "Service,Runtime,Database,Workflows,Routes\nhelpdesk,Go,tickets,T1,1\naudit,Go,review,R2,0\n")
	write(t, "registers/Ownership.csv", "ID,Service,Database\nT1,helpdesk,tickets\nR2,audit,review\n")
	write(t, "inputs/policy.json", `{"T1":{"rights":{"Staff":["view"]}},"R2":{"rights":{"Officer":["inspect"]}}}`)
	const routes = "ID,Source,Target,Publisher,Recipient,Mode,Subject,Reply\nLink7,T1,R2,helpdesk,audit,Broker,review.send.v1,review.reply.v1\n"
	write(t, "registers/Referrals.csv", routes)
	run(t, false, "workspace", "import", ".", "spec", "--dry-run")
	const grants = "Subject,Publisher,Subscriber,Payload\nreview.send.v1,helpdesk,audit,referral\nreview.reply.v1,audit,helpdesk,receipt\n"
	write(t, "registers/Broker-ACL.csv", grants)
	run(t, true, "workspace", "import", ".", "spec")
	run(t, true, "workspace", "spec/workspace.json", "out")
	t.Setenv("GOWORK", "off")
	for _, name := range []string{"helpdesk", "audit"} {
		dir := "out/services/" + name
		mustContain(t, read(t, dir+"/internal/adapters/commands/routes_gen.go"), "Link7", "review.send.v1", "review.reply.v1")
		mustContain(t, read(t, dir+"/go.mod"), "github.com/nats-io/nats.go")
		cmd := exec.Command("go", "test", "./internal/adapters/commands", "./internal/application/workflow")
		cmd.Dir = dir
		if b, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v %.1300s", err, b)
		}
	}
	const spec = "spec/workspace.json"
	manifest := read(t, spec)
	write(t, spec, strings.Replace(manifest, "review.send.v1", "unapproved.v1", 1))
	run(t, false, "workspace", spec, "malformed", "--dry-run")
	write(t, spec, strings.ReplaceAll(manifest, `"registerWorkflow": true`, `"registerWorkflow": false`))
	run(t, true, "workspace", spec, "previous")
	const handler = "previous/services/helpdesk/contract_handlers.go"
	body := read(t, handler) + "\n// Authored owner code.\n"
	write(t, handler, body)
	write(t, spec, manifest)
	preview := run(t, true, "workspace", "sync", spec, "previous", "--dry-run")
	_, digest, ok := strings.Cut(preview, "--approve ")
	if !ok {
		t.Fatal("no upgrade digest")
	}
	run(t, true, "workspace", "sync", spec, "previous", "--approve", strings.Fields(digest)[0])
	if read(t, handler) != body {
		t.Fatal("overwrote owner code")
	}
	cmd := exec.Command("go", "test", "./...")
	cmd.Dir = "previous/services/helpdesk"
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %.1300s", err, b)
	}
	for _, bad := range []string{"review.*", "review..v1", "review.reply.v1"} {
		write(t, "registers/Referrals.csv", strings.ReplaceAll(routes, "review.send.v1", bad))
		write(t, "registers/Broker-ACL.csv", strings.ReplaceAll(grants, "review.send.v1", bad))
		run(t, false, "workspace", "import", ".", "another", "--dry-run")
	}
	if _, err := os.Stat("another"); !os.IsNotExist(err) {
		t.Fatal("preview wrote workspace")
	}
}

func TestRegisterExplicitCommand(t *testing.T) {
	registerFixture(t)
	write(t, "inputs/policy.json", `{"T1":{"rights":{"Agent":["revise"]}}}`)
	write(t, "registers/Routes.csv", "Operation,Method,Path,Permission,Authentication,IfMatch,Service,Workflow\neditTicket,PATCH,/tickets/{ticket},revise,staff,True,helpdesk,T1\n")
	const api = `{"openapi":"3.0.3","components":{"securitySchemes":{"staff":{"type":"http","scheme":"bearer"}}},
	"paths":{"/tickets/{ticket}":{"patch":{"security":[{"staff":[]}],"operationId":"editTicket","x-permission":"revise","parameters":[
	{"name":"ticket","in":"path","required":true,"schema":{"type":"string"}},
	{"name":"If-Match","in":"header","required":true,"schema":{"type":"string"}},
	{"name":"Idempotency-Key","in":"header","required":true,"schema":{"type":"string"}}],
	"requestBody":{"required":true,"content":{"application/json":{"schema":{"type":"object"}}}},
	"responses":{"200":{"content":{"application/json":{"schema":{"type":"object"}}}}}}}}}`
	write(t, "services/helpdesk/openapi.json", strings.Replace(api, "Idempotency-Key", "Unrelated", 1))
	run(t, false, "workspace", "import", ".", "spec", "--dry-run")
	write(t, "services/helpdesk/openapi.json", api)
	run(t, true, "workspace", "import", ".", "spec")
	run(t, true, "workspace", "spec/workspace.json", "out")
	t.Chdir("out/services/helpdesk")
	mustContain(t, read(t, "internal/adapters/commands/bindings_gen.go"), "editTicket", "ticket", "DecodeEditTicketRequest")
	t.Setenv("GOWORK", "off")
	if b, err := exec.Command("go", "test", "./internal/adapters/commands", "./internal/application/workflow").CombinedOutput(); err != nil {
		t.Fatalf("%v %.1300s", err, b)
	}
}
