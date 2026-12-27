package scaffold

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

const (
	orderSpec = "internal/modules/order/order.spec.json"
	orderHook = "internal/modules/order/hooks.go"
	orderCode = "internal/modules/order/module_gen.go"
)

func workflowResult[T any](t *testing.T, raw string) T {
	t.Helper()
	var value T
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		t.Fatalf("invalid workflow JSON: %v", err)
	}
	return value
}

func exportOrder(t *testing.T) managedWorkflow {
	t.Helper()
	return workflowResult[managedWorkflow](t, run(t, true, "workflow", "show", "order", "--managed"))
}

func proposeOrder(t *testing.T, next managedWorkflow) {
	t.Helper()
	raw, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	write(t, "../proposal.json", string(raw))
}

func reviewOrder(t *testing.T, before, after managedWorkflow) string {
	t.Helper()
	proposeOrder(t, after)
	review := workflowResult[struct {
		Before, After  managedWorkflow
		Changed        bool
		File, Approval string
	}](t, run(t, true, "workflow", "set", "order", "../proposal.json", "--managed", "--dry-run"))
	changed := !reflect.DeepEqual(before, after)
	if !reflect.DeepEqual(review.Before, before) || !reflect.DeepEqual(review.After, after) ||
		review.Changed != changed || review.File != orderSpec {
		t.Fatalf("unexpected workflow review: %+v", review)
	}
	if digest, err := hex.DecodeString(review.Approval); err != nil || len(digest) != 32 {
		t.Fatal("missing review digest")
	}
	return review.Approval
}

func applyOrder(t *testing.T, approval string, next managedWorkflow) managedWorkflow {
	t.Helper()
	before := read(t, orderSpec)
	saved := workflowResult[struct {
		Status, File, Backup string
		RequiresGeneration   bool
	}](t, run(t, true, "workflow", "set", "order", "../proposal.json", "--managed", "--approve", approval))
	if saved.Status != "updated" || !saved.RequiresGeneration || saved.File != orderSpec ||
		filepath.ToSlash(filepath.Dir(saved.Backup)) != ".kimepop/.gui-backups" ||
		read(t, filepath.Join(saved.Backup, orderSpec)) != before {
		t.Fatal("save did not identify the changed declaration and its exact prior version")
	}
	got := exportOrder(t)
	if got.Revision == next.Revision || len(got.Revision) != 64 {
		t.Fatal("published revision did not change")
	}
	next.Revision = got.Revision
	if !reflect.DeepEqual(got, next) {
		t.Fatalf("reopened workflow differs from approved review: %+v", got)
	}
	return got
}

func TestManagedWorkflowRoundTrip(t *testing.T) {
	startProject(t)
	run(t, true, "m", "order", "--fields", "code:string,units:integer,proof:string", "--statuses", "draft,review,rework,accepted",
		"--module-options", `{"permissions":{"read":"order:inspect"},"customActions":{"accept":{
		"from":["review"],"to":["accepted"],"method":"PATCH","path":"accept","permission":"order:accept","event":"ACCEPTED"}}}`)
	// Preserve the developer's formatting and hook across both revisions.
	original := strings.Replace(read(t, orderSpec), `"name":`, `"name"   :`, 1)
	write(t, orderSpec, original)
	hook := read(t, orderHook) + "\n// Authored warehouse checks.\n"
	write(t, orderHook, hook)
	generated := read(t, orderCode)
	initial := exportOrder(t)
	if initial.Format != "kimepop.workflow.v1" || initial.Runtime != "go" || initial.Service != "inventory" ||
		initial.Module != "order" || initial.Initial != "draft" || len(initial.Revision) != 64 ||
		!slices.Equal(initial.Statuses, []string{"draft", "review", "rework", "accepted"}) ||
		!slices.Equal(initial.Managed, []string{"accepted"}) || !slices.Equal(initial.Owners["accepted"], []string{"accept"}) ||
		initial.Policy != nil || initial.Transitions != nil {
		t.Fatalf("unexpected initial workflow: %+v", initial)
	}
	first := initial
	first.Transitions = map[string][]string{"draft": {"review", "rework"}, "review": {"accepted", "rework"}, "rework": {"draft"}, "accepted": {}}
	first.Policy = &schema.WorkflowPolicy{
		Version: 1, MigrateFrom: new(0), FinalStatuses: []string{"accepted"},
		Calendar: &schema.WorkflowCalendar{Weekdays: []int{1, 2, 3, 4, 5}},
		Rules:    []schema.WorkflowRule{{ID: "positive", Condition: schema.WorkflowCondition{Field: "units", Op: "gt", Value: "0"}}},
		Guards:   []schema.WorkflowGuard{{From: "draft", To: "review", Rule: "positive", Required: []string{"code"}, Reason: true}},
	}
	approval := reviewOrder(t, initial, first)
	if read(t, orderSpec) != original || read(t, orderCode) != generated {
		t.Fatal("dry run changed project source")
	}
	if _, err := os.Stat(".kimepop/.gui-backups"); !os.IsNotExist(err) {
		t.Fatal("dry run created a backup")
	}
	active := applyOrder(t, approval, first)
	mustContain(t, refused(t, "workflow", "set", "order", "../proposal.json", "--managed", "--approve", approval), "scope changed")

	// Narrow a previously reviewed graph and add a requirement without
	// weakening the original rule or the action that owns acceptance.
	next := exportOrder(t)
	next.Transitions["draft"] = []string{"review"}
	next.Policy.Version, next.Policy.MigrateFrom = 2, new(1)
	next.Policy.Guards[0].Permission = "order:submit"
	next.Policy.Guards[0].Required = []string{"code", "proof"}
	next.Policy.Guards = append(next.Policy.Guards, schema.WorkflowGuard{From: "review", To: "accepted", Independent: true})
	review := reviewOrder(t, active, next)
	saved := applyOrder(t, review, next)
	mustContain(t, read(t, orderSpec), `"name"   :`, "order:inspect", "order:accept")
	if read(t, orderCode) != generated {
		t.Fatal("approval rewrote the runtime before generation")
	}
	run(t, true, "generate")
	mustContain(t, read(t, orderCode), "order:submit", "order:accept")
	if read(t, orderHook) != hook || !reflect.DeepEqual(exportOrder(t), saved) || run(t, true, "generate") != "" {
		t.Fatal("regeneration changed the hook, workflow or generated output")
	}
	type edge struct {
		Module, From, To                           string
		Actions                                    []string
		ChangeStatus, RuntimeAuthorizationRequired bool
		PolicyVersion                              int
		Guard                                      schema.WorkflowGuard
	}
	for _, guard := range next.Policy.Guards {
		got := workflowResult[edge](t, run(t, true, "workflow", "check", "order", guard.From, guard.To, "--managed"))
		expected := edge{Module: "order", From: guard.From, To: guard.To, PolicyVersion: 2, Guard: guard, RuntimeAuthorizationRequired: true, ChangeStatus: true, Actions: []string{}}
		if guard.To == "accepted" {
			expected.Actions, expected.ChangeStatus = []string{"accept"}, false
		}
		if !reflect.DeepEqual(got, expected) {
			t.Fatalf("unexpected managed edge: %+v", got)
		}
	}
	mustContain(t, refused(t, "workflow", "check", "order", "draft", "rework", "--managed"), "transition absent")
	unchanged := reviewOrder(t, saved, saved)
	out := run(t, true, "workflow", "set", "order", "../proposal.json", "--managed", "--approve", unchanged)
	mustContain(t, out, `"status":"unchanged"`, orderSpec)
	entries, err := os.ReadDir(".kimepop/.gui-backups")
	if err != nil || len(entries) != 3 { // Two revisions and .gitignore.
		t.Fatal("expected exactly two backups after the replay and unchanged proposal")
	}
}

func TestManagedWorkflowRejectsUnsafeProposals(t *testing.T) {
	startProject(t)
	run(t, true, "m", "order", "--fields", "code:string,units:integer", "--statuses", "draft,review,accepted",
		"--module-options", `{
			"transitions":{"draft":["review"],"review":["accepted"],"accepted":[]},
			"customActions":{"accept":{"from":["review"],"to":["accepted"],"method":"PATCH","path":"accept","permission":"order:accept","event":"ACCEPTED"}},
			"workflowPolicy":{"version":3,"finalStatuses":["accepted"],"calendar":{"weekdays":[1,2,3,4,5]},
				"rules":[{"id":"positive","condition":{"field":"units","op":"gt","value":"0"}}],
				"guards":[{"from":"draft","to":"review","required":["code"],"reason":true,"rule":"positive"}]}
		}`)
	original := read(t, orderSpec)
	next := exportOrder(t)
	next.Policy.Version, next.Policy.MigrateFrom = 4, new(3)
	next.Policy.Guards[0].Independent = true
	approval := reviewOrder(t, exportOrder(t), next)
	valid := read(t, "../proposal.json")
	for _, args := range [][]string{
		{"show", "order", "--managed", "--dry-run"},
		{"check", "order", "--managed"},
		{"set", "order", "../proposal.json", "--approve", approval},
		{"set", "order", "../proposal.json", "--managed"},
		{"set", "order", "../proposal.json", "--managed", "--dry-run", "--approve", approval},
		{"set", "order", "../proposal.json", "--managed", "--approve", approval, "--approve", approval},
	} {
		mustContain(t, refused(t, append([]string{"workflow"}, args...)...), "use --managed")
	}
	const (
		scope     = "workflow scope changed"
		graph     = "unambiguous workflow"
		protected = "keep existing rules"
	)
	for _, tc := range []struct {
		name, reason string
		edit         func(*managedWorkflow)
	}{
		{"different service", scope, func(w *managedWorkflow) { w.Service = "warehouse" }},
		{"different module", scope, func(w *managedWorkflow) { w.Module = "invoice" }},
		{"unlock action", scope, func(w *managedWorkflow) { w.Managed = []string{} }},
		{"replace owner", scope, func(w *managedWorkflow) { w.Owners["accepted"] = []string{"other"} }},
		{"missing state", graph, func(w *managedWorkflow) { delete(w.Transitions, "accepted") }},
		{"null state", graph, func(w *managedWorkflow) { w.Transitions["accepted"] = nil }},
		{"bypass review", graph, func(w *managedWorkflow) { w.Transitions["draft"] = []string{"accepted"} }},
		{"strand action", "keep a path", func(w *managedWorkflow) { w.Transitions["review"] = []string{} }},
		{"skip previous version", "increase the workflow policy version", func(w *managedWorkflow) { w.Policy.MigrateFrom = new(1) }},
		{"clear final states", protected, func(w *managedWorkflow) { w.Policy.FinalStatuses = nil }},
		{"change calendar", protected, func(w *managedWorkflow) { w.Policy.Calendar = nil }},
		{"lower minimum", protected, func(w *managedWorkflow) { w.Policy.Rules[0].Condition.Value = "-1" }},
		{"drop guard", protected, func(w *managedWorkflow) { w.Policy.Guards = nil }},
		{"change delegation", protected, func(w *managedWorkflow) { w.Policy.Guards[0].DelegateMinutes = 15 }},
		{"drop required field", protected, func(w *managedWorkflow) { w.Policy.Guards[0].Required = nil }},
		{"drop reason", protected, func(w *managedWorkflow) { w.Policy.Guards[0].Reason = false }},
		{"unknown field", "public fields", func(w *managedWorkflow) { w.Policy.Guards[0].Required = []string{"code", "missing"} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			attempt := workflowResult[managedWorkflow](t, valid)
			tc.edit(&attempt)
			proposeOrder(t, attempt)
			mustContain(t, refused(t, "workflow", "set", "order", "../proposal.json", "--managed", "--dry-run"), tc.reason)
		})
	}
	write(t, "../proposal.json", strings.Replace(valid, `"version": 4`, `"version": 3, "version": 4`, 1))
	mustContain(t, refused(t, "workflow", "set", "order", "../proposal.json", "--managed", "--dry-run"), graph)
	// Even a semantically equivalent reformat needs its own approval.
	write(t, "../proposal.json", valid+"\n")
	mustContain(t, refused(t, "workflow", "set", "order", "../proposal.json", "--managed", "--approve", approval), "approval changed")
	write(t, "../proposal.json", valid)
	hook := read(t, orderHook) + "\n// New policy check after preview.\n"
	write(t, orderHook, hook)
	mustContain(t, refused(t, "workflow", "set", "order", "../proposal.json", "--managed", "--approve", approval), "approval changed")
	if _, err := os.Stat(".kimepop/.gui-backups"); !os.IsNotExist(err) || read(t, orderSpec) != original || read(t, orderHook) != hook {
		t.Fatal("refusal changed the declaration, authored hook or backups")
	}
}

func TestManagedWorkflowDeliveryContracts(t *testing.T) {
	startProject(t)
	run(t, true, "m", "order", "--fields", "code:string!", "--statuses", "draft,review,submitted",
		"--module-options", `{"transitions":{"draft":["review","submitted"],"review":["submitted"],"submitted":[]}}`)
	original := read(t, orderSpec)
	before := exportOrder(t)
	next := before
	next.Transitions = map[string][]string{"draft": {"review"}, "review": {"submitted"}, "submitted": {}}
	approval := reviewOrder(t, before, next)
	const file = "integrations/contracts.json"
	if err := os.MkdirAll("integrations", 0700); err != nil {
		t.Fatal(err)
	}
	const delivery = `{"version":1,"service":"inventory","integrations":[{
		"id":"send-review","version":1,"enabled":true,"source":"inventory","sourceModule":"order",
		"trigger":"changeStatus","transition":["draft","submitted"],"protocol":"event","topic":"orders.review",
		"target":"billing","targetModule":"invoice","method":"POST","path":"/api/v1/invoices",
		"permission":"invoice:create","tenant":"default","organization":"",
		"mappings":[{"from":"code","to":"reference","type":"string","transform":"copy","required":true}]
	}]}`
	for _, raw := range []string{delivery, strings.Replace(delivery, `"enabled":true`, `"enabled":false`, 1)} {
		write(t, file, raw)
		// Establish that the contract is valid with the original graph.
		reviewOrder(t, before, before)
		proposeOrder(t, next)
		mustContain(t, refused(t, "workflow", "set", "order", "../proposal.json", "--managed", "--dry-run"), "installed deliveries")
		mustContain(t, refused(t, "workflow", "set", "order", "../proposal.json", "--managed", "--approve", approval), "installed deliveries")
		if read(t, file) != raw || read(t, orderSpec) != original {
			t.Fatal("narrowing the graph stranded a delivery")
		}
	}
	// Even a compatible contract installed after review changes its scope.
	intact := strings.Replace(delivery, `"submitted"`, `"review"`, 1)
	write(t, file, intact)
	mustContain(t, refused(t, "workflow", "set", "order", "../proposal.json", "--managed", "--approve", approval), "approval changed")
	applyOrder(t, reviewOrder(t, before, next), next)
	if read(t, file) != intact {
		t.Fatal("approved graph rewrote the installed contract")
	}
}

func TestManagedWorkflowPublicationIsReadOnly(t *testing.T) {
	startProject(t)
	run(t, true, "m", "order", "--fields", "title:string!", "--publication")
	original := read(t, orderSpec)
	doc := exportOrder(t)
	if !slices.Equal(doc.Owners["published"], []string{"publish"}) {
		t.Fatal("publication owner omitted from the exported graph")
	}
	proposeOrder(t, doc)
	mustContain(t, refused(t, "workflow", "set", "order", "../proposal.json", "--managed", "--dry-run"), "protected lifecycle")
	if read(t, orderSpec) != original {
		t.Fatal("managed review changed the protected publication source")
	}
}
