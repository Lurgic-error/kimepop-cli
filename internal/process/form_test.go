package process

import (
	"encoding/json"
	"strings"
	"testing"
)

func questionnaire() Form {
	return Form{
		Public: true, Declarations: []string{"accuracy"},
		Sections: []Section{
			{Name: "identity", Step: 1, Questions: []Question{{Key: "member", Kind: "choice", Choices: []string{"yes", "no"}, Required: true}, {Key: "detail", Kind: "text", VisibleIf: &Condition{"member", "eq", "yes"}, Required: true}}},
			{Name: "order", Step: 2, Questions: []Question{{Key: "items", Kind: "group", Repeat: 3, Children: []Question{{Key: "description", Kind: "text", Required: true}}}, {Key: "units", Kind: "number", Required: true}, {Key: "price", Kind: "number", Required: true}, {Key: "amount", Kind: "number", Product: []string{"units", "price"}}, {Key: "proof", Kind: "file", RequiredIf: &Condition{"units", "gte", "2"}}}},
		}}
}
func TestFormLifecycle(t *testing.T) {
	at := instant("2026-01-01T00:00:00Z")
	h := History[Form]{Tenant: "east", Resource: "survey"}
	author := Principal{Tenant: "east", ID: "writer", Permissions: []string{"survey:propose"}}
	checker := Principal{Tenant: "east", ID: "checker", Permissions: []string{"survey:approve", "survey:export"}}
	f := questionnaire()
	if err := f.Propose(&h, author, at, Interval{From: at}, 0, "launch"); err != nil {
		t.Fatal(err)
	}
	guest := Principal{Tenant: "east", ID: "guest-session"}
	if _, err := OpenForm(h, guest, at, "a", true); err == nil {
		t.Fatal("draft public")
	}
	if err := h.Review(checker, at, true, "launch"); err != nil {
		t.Fatal(err)
	}
	entry, err := OpenForm(h, guest, at, "a", true)
	if err != nil {
		t.Fatal(err)
	}
	info, err := entry.Definition.Schema()
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(info)
	for _, s := range []string{"https://json-schema.org/draft/2020-12/schema", "maxItems", "description", "additionalProperties", "readOnly", "member", "identity", "x-sections"} {
		if !strings.Contains(string(raw), s) {
			t.Fatal(s)
		}
	}
	draft := Answers{"member": "yes"}
	if err := entry.Save(guest, 0, at, draft, 1, false, nil); err != nil {
		t.Fatal(err)
	}
	draft["member"] = "no"
	if entry.Answers["member"] != "yes" {
		t.Fatal("aliased draft")
	}
	if entry.Save(guest, 0, at, draft, 1, false, nil) == nil {
		t.Fatal("stale draft accepted")
	}
	wrong := guest
	wrong.ID = "someone"
	if entry.Save(wrong, 1, at, draft, 1, false, nil) == nil {
		t.Fatal("session crossover")
	}
	valid := Answers{"member": "no", "items": []any{map[string]any{"description": "item"}}, "units": "3", "price": "0.10", "proof": "f1", "accuracy": true}
	allow := func(p Principal, form, id string) bool { return p.ID == guest.ID && form == "a" && id == "f1" }
	for _, patch := range []Answers{{"member": "yes"}, {"member": "maybe"}, {"detail": "hidden"}, {"items": []any{map[string]any{}}}, {"items": []any{1, 2, 3, 4}}, {"accuracy": false}, {"amount": "0"}, {"administrator": true}, {"proof": "f2"}, {"units": "-"}, {"proof": nil}} {
		row, _ := clone(valid)
		for k, v := range patch {
			row[k] = v
		}
		if entry.Save(guest, 1, at, row, 2, true, allow) == nil {
			t.Fatal("bad submission", patch)
		}
	}
	if err := entry.Save(guest, 1, at, valid, 2, true, allow); err != nil {
		t.Fatal(err)
	}
	if entry.Answers["amount"] != "0.3" || entry.Submitted.IsZero() || entry.Revision != 2 {
		t.Fatal(entry.Answers)
	}
	if entry.Save(guest, 2, at, draft, 1, false, nil) == nil {
		t.Fatal("submitted edit")
	}
	f.Public = false
	if err := f.Propose(&h, author, at, Interval{From: at}, 1, "private"); err != nil {
		t.Fatal(err)
	}
	if err := h.Review(checker, at, true, "close"); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenForm(h, guest, at, "b", true); err == nil {
		t.Fatal("anonymous access")
	}
	if _, err := OpenForm(h, guest, at, "b", false); err == nil {
		t.Fatal("ungranted access")
	}
	guest.Permissions = []string{"survey:submit"}
	if next, err := OpenForm(h, guest, at, "b", false); err != nil || next.Version != 2 || entry.Version != 1 || !entry.Definition.Public {
		t.Fatal("lost form snapshot", err)
	}
	if _, err := ExportForms(guest, "survey", []Submission{entry}); err == nil {
		t.Fatal("unauthorized export")
	}
	data, err := ExportForms(checker, "survey", []Submission{entry})
	if err != nil || !json.Valid(data) || !strings.Contains(string(data), "0.3") || strings.Contains(string(data), "guest-session") {
		t.Fatal("export failed", err)
	}
	wrong = checker
	wrong.Tenant = "west"
	if _, err := ExportForms(wrong, "survey", []Submission{entry}); err == nil {
		t.Fatal("cross tenant export")
	}
}
func TestFormDefinition(t *testing.T) {
	for _, change := range []func(*Form){
		func(f *Form) { f.Sections[0].Questions[0].Key = "detail" },
		func(f *Form) { f.Sections[1].Questions[3].Product = []string{"units", "amount"} },
		func(f *Form) { f.Sections[0].Questions[1].VisibleIf.Field = "absent" },
		func(f *Form) { f.Sections[1].Questions[0].Repeat = 0 },
		func(f *Form) { f.Sections[0].Step = 0 },
		func(f *Form) { f.Declarations = []string{"items"} },
	} {
		f := questionnaire()
		change(&f)
		if _, err := f.Schema(); err == nil {
			t.Fatal("invalid form accepted")
		}
	}
}
