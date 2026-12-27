package scaffold

import (
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"os/exec"
	"reflect"
	"slices"
	"strings"
	"testing"
)

const decisionSpec = `{"name":"invoice","domain":"billing","fields":{"title":"string!","client":{"type":"ref","to":"client","copy":{"clientName":"name"},"mode":"sync","onArchive":"restrict","status":["active"]},"secret":{"inputOnly":true},"computed":{"internal":true},"code":{"updatable":false}},"statuses":["draft","approved","paid"],"initialStatus":"draft","managedStatuses":["paid"],"transitions":{"draft":["approved"]},"customActions":{"approve":{"to":"approved","event":"APPROVED","input":{"note":"string!"},"set":{"title":"input.note"},"permission":"finance:approve"},"sendBack":{"from":"approved","event":"SENT_BACK"},"report":{"target":"query","input":{"label":{"description":"*/ free text"}}},"importMany":{"target":"collection","event":"IMPORTED","uses":["client"],"transaction":true}}}`

func decisionProject(t *testing.T) {
	t.Helper()
	startProject(t)
	run(t, true, "m", "client", "-f", "name:string!", "--statuses", "active,closed")
	run(t, true, "m", "invoice")
	write(t, "internal/modules/invoice/invoice.spec.json", decisionSpec)
	run(t, true, "g")
}
func compileJSON(t *testing.T, raw string) schema.Module {
	t.Helper()
	s, err := parseSpec([]byte(raw), false)
	if err != nil {
		t.Fatal(err)
	}
	m, err := compile(s.Name, s, nil)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestNodeSerialisation(t *testing.T) {
	for _, raw := range []string{decisionSpec, `{"name":"invoice","fields":{},"actions":[]}`, `{"name":"invoice","fields":{"client":{"type":"ref","to":"client","check":false,"onDelete":"allow"},"tag":{"type":"string","updatable":false,"trim":false}},"actions":["create"],"customActions":{"report":{"target":"query"}}}`} {
		s, err := parseSpec([]byte(raw), false)
		if err != nil {
			t.Fatal(err)
		}
		before := string(pretty(s))
		first, err := compile("invoice", s, nil)
		if err != nil {
			t.Fatal(err)
		}
		if string(pretty(s)) != before || !reflect.DeepEqual(first, compileJSON(t, before)) {
			t.Error("declarations changed on round trip")
		}
		if len(s.CustomActions) == 0 {
			if strings.Contains(before, "customActions") || len(first.Routes) != 0 {
				t.Error("lost explicit empty actions")
			}
			continue
		}
		if a := first.CustomActions["report"]; a.Method != "GET" || a.Event != "" || a.Path != "report" {
			t.Error("query defaults")
		}
		if first.Routes[len(first.Routes)-1].Permission != "invoice:read" && len(s.CustomActions) == 1 {
			t.Error("query-only permission")
		}
		if raw != decisionSpec {
			continue
		}
		if !first.Fields["computed"].Internal || !first.Fields["secret"].InputOnly || !first.CustomActions["approve"].Input["note"].Required || !slices.Equal(first.ManagedStatuses, []string{"paid", "approved"}) || len(s.ManagedStatuses) != 1 {
			t.Error("lost ownership or visibility")
		}
		if a := first.CustomActions["sendBack"]; a.Target != "record" || a.Path != "send-back" || a.Method != "PATCH" || a.Name != "sendBackInvoice" {
			t.Errorf("record defaults %v", a)
		}
		if a := first.CustomActions["importMany"]; a.Method != "POST" || !slices.Equal(a.Uses, []string{"client"}) || a.Transaction == nil || !*a.Transaction {
			t.Error("collection")
		}
		if strings.Count(before, `"permission"`) != 1 || strings.Contains(before, "invoice:read") {
			t.Error("serialized derived permissions")
		}
	}
}

func TestNodeRouteMatrix(t *testing.T) {
	m := compileJSON(t, decisionSpec)
	routes := map[string]string{}
	for _, r := range m.Routes {
		name := operationID(m, r)
		if routes[name] != "" {
			t.Error("duplicate " + name)
		}
		routes[name] = r.Method + " " + strings.TrimPrefix(r.Path, "/api/v1/invoices") + " " + r.Permission + " " + strings.TrimPrefix(r.Event, "BILLING_INVOICE_")
		if r.Method != "GET" && !strings.HasPrefix(r.Event, "BILLING_INVOICE_") {
			t.Error("wrong event prefix")
		}
		if r.Bulk != strings.Contains(r.Path, "/bulk") {
			t.Error("bad bulk marker")
		}
	}
	expected := map[string]string{"listInvoices": "GET  invoice:read ", "findInvoice": "GET /{invoiceId} invoice:read ", "lookupInvoices": "GET /lookup invoice:read ", "createInvoice": "POST  invoice:create CREATED", "createInvoices": "POST /bulk invoice:create BULK_CREATED", "updateInvoice": "PATCH /{invoiceId} invoice:update UPDATED", "updateInvoices": "PATCH /bulk invoice:update UPDATED", "archiveInvoice": "PATCH /{invoiceId}/archive invoice:archive ARCHIVED", "archiveInvoices": "PATCH /bulk/archive invoice:archive ARCHIVED", "restoreInvoice": "PATCH /{invoiceId}/restore invoice:restore RESTORED", "restoreInvoices": "PATCH /bulk/restore invoice:restore RESTORED", "changeInvoiceStatus": "PATCH /{invoiceId}/status invoice:changeStatus STATUS_CHANGED", "deleteInvoice": "DELETE /{invoiceId} invoice:delete DELETED", "deleteInvoices": "DELETE /bulk invoice:delete DELETED", "approveInvoice": "PATCH /{invoiceId}/approve finance:approve APPROVED", "sendBackInvoice": "PATCH /{invoiceId}/send-back invoice:sendBack SENT_BACK", "importManyInvoice": "POST /import-many invoice:importMany IMPORTED", "reportInvoice": "GET /report invoice:read "}
	if !reflect.DeepEqual(routes, expected) {
		t.Errorf("routes %v", routes)
	}
	for _, act := range []string{"list", "find", "update", "create"} {
		one := compileJSON(t, `{"name":"person","domain":"person","plural":"people","actions":["`+act+`"],"bulk":false,"fields":{},"permissions":{"read":"roster:view"}}`)
		read := act == "find" || act == "list"
		if len(one.Routes) != map[bool]int{true: 2, false: 1}[read] || one.Path != "/api/v1/people" || one.Prefix != "PERSON" || one.Routes[0].Action != act {
			t.Error(act)
		}
		if read && (one.Routes[1].Action != "lookup" || one.Routes[1].Permission != "roster:view") {
			t.Error("lookup")
		}
	}
	decisionProject(t)
	run(t, true, "add-sub-module", "invoice", "line", "--statuses", "new,posted")
	mustContain(t, read(t, "internal/modules/invoice/line/README.md"), "generate invoice/line")
	mustContain(t, read(t, "docs/API.md"), "/invoices/lines/{lineId}/status")
	if run(t, true, "g") != "" {
		t.Error("regeneration changed routes")
	}
}

func TestNodeApiReference(t *testing.T) {
	decisionProject(t)
	run(t, true, "add-sub-module", "invoice", "line")
	run(t, true, "m", "memo")
	write(t, "internal/modules/memo/memo.spec.json", `{"name":"memo","actions":["create"],"fields":{"client":{"type":"ref","to":"client","check":false,"onDelete":"allow"}}}`)
	run(t, true, "g")
	api := document(t)
	paths := property(t, api, "paths")
	for _, k := range []string{"/api/v1/memos/lookup", "/api/v1/memos/{memoId}"} {
		if paths[k] != nil {
			t.Error("extra route " + k)
		}
	}
	var visit func(any)
	visit = func(v any) {
		switch x := v.(type) {
		case object:
			for k, v := range x {
				if k == "$ref" {
					property(t, api, strings.Split(strings.TrimPrefix(v.(string), "#/"), "/")...)
				}
				visit(v)
			}
		case []any:
			for _, v := range x {
				visit(v)
			}
		}
	}
	visit(api)
	const path = "/api/v1/invoices"
	op := property(t, paths, path+"/{invoiceId}", "delete")
	mustContain(t, string(pretty(property(t, op, "requestBody"))), `"required": [`, `"reason"`)
	mustContain(t, string(pretty(property(t, op, "responses"))), "422", "BusinessRuleError")
	mustContain(t, string(pretty(property(t, paths, path+"/lookup", "get", "responses"))), `"label"`, `"id"`, `"isArchived"`)
	list := string(pretty(property(t, paths, path, "get")["parameters"]))
	mustContain(t, list, `"code"`, `"client"`)
	if strings.Contains(list, "computed") || strings.Contains(list, "secret") {
		t.Error("private filter")
	}
	mustContain(t, string(pretty(property(t, paths, path+"/lines", "get")["parameters"])), `"invoice"`)
	mustContain(t, string(pretty(property(t, paths, path+"/report", "get")["parameters"])), "*/ free text")
	for key, want := range map[string]string{"approve": "to approved", "send-back": "from approved"} {
		mustContain(t, string(pretty(property(t, paths, path+"/{invoiceId}/"+key, "patch"))), want)
	}
	f := property(t, api, "components", "schemas", "invoice", "properties", "client")
	if f["type"] != "string" || f["x-kimepop-ref"] != "client" || f["example"] != nil {
		t.Error("incorrect reference")
	}
	md := read(t, "docs/API.md")
	mustContain(t, md, "delete requires a reason", "Allowed transitions", "Parent field", "Locked fields", "Managed statuses", "List filters", "Sort keys", "### Actions", "to approved", "from approved", "### References", "### Referenced by", "nothing is checked", "dangle", "/lookup")
	_, plain := (project{modules: map[string]schema.Module{"plain": {Key: "plain"}}}).docs()
	if strings.Contains(string(plain), "### Reference") {
		t.Error("empty references section")
	}
}

func TestGeneratedContracts(t *testing.T) {
	decisionProject(t)
	run(t, true, "m", "empty")
	run(t, true, "add-sub-module", "invoice", "line")
	test := func(want string) {
		t.Helper()
		cmd := exec.Command("go", "test", "-count=1", "./internal/modules/...", "./internal/application")
		data, err := cmd.CombinedOutput()
		if want == "" && err != nil || want != "" && (err == nil || !strings.Contains(string(data), want)) {
			t.Errorf("want %q got %v\n%s", want, err, data)
		}
	}
	test("")
	const path = "internal/modules/invoice/module_gen.go"
	old := read(t, path)
	for _, pair := range [][3]string{{"invoice:read", "invoice:other", "TestGeneratedContract"}, {"finance:approve", "finance:other", "TestGeneratedContract"}, {`"mode": "sync"`, `"mode": "snapshot"`, "TestGeneratedContract"}} {
		edited := strings.ReplaceAll(old, pair[0], pair[1])
		if edited == old {
			t.Fatalf("fixture missing %s", pair[0])
		}
		write(t, path, edited)
		test(pair[2])
		write(t, path, old)
	}
	mustContain(t, read(t, "internal/modules/invoice/fixtures_gen_test.go"), "TestCreateExample", "TestEntityExample", "TestActionInputs")
	mustContain(t, read(t, "internal/modules/contracts_gen_test.go"), "TestReferenceContracts", "TestRecordActions")
}
func TestNodeReferenceGuide(t *testing.T) {
	guide := string(asset("docs/GO.md"))
	for _, v := range []any{schema.Spec{}, schema.Field{}, schema.Action{}} {
		typ := reflect.TypeOf(v)
		for i := 0; i < typ.NumField(); i++ {
			name, _, _ := strings.Cut(typ.Field(i).Tag.Get("json"), ",")
			mustContain(t, guide, "`"+name+"`")
		}
	}
	for _, key := range slices.Concat(types, standard) {
		mustContain(t, guide, "`"+key+"`")
	}
	mustContain(t, guide, "TRUST_PROXY=true", "initialStatus", "ctx.Call", "permissions", "fixtures", "createdBy", "lastModifiedBy", "registry")
	for _, text := range []string{guide, string(asset(projectAssets + "AGENTS.md.tmpl"))} {
		mustContain(t, text, "return false", "bool", "ctx.Call", "one at a time", "after commit", "may run more than once", "undeclared actions", "display", "lookup", "ref")
	}
}

func TestReferenceContractGuidance(t *testing.T) {
	guide := strings.Join(strings.Fields(string(asset("docs/GO.md"))), " ")
	mustContain(t, guide, "Archive does not consult", "endsAt", "startsAt", "reference values after the write", "SubscribeFrom", "external session", "transaction starts", "status changes", "permission", "actor", "lookup")
}
