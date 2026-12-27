package locale

import (
	"testing"
	"time"
)

func TestLanguagePacks(t *testing.T) {
	at := time.Date(2026, 6, 30, 22, 0, 0, 0, time.UTC)
	sw, err := Load("sw", "TZ", "Africa/Dar_es_Salaam", 7)
	if err != nil || sw.Date(at) != "01/07/2026" || sw.Year(at) != 2026 || sw.Year(at.Add(-24*time.Hour)) != 2025 {
		t.Fatal(err)
	}
	en, err := Load("en", "US", "UTC", 1)
	if err != nil || en.Date(at) != "06/30/2026" || en.Number(-12345) != "-12,345" || sw.Money(103, "TZS", 2) != "TZS 1.03" {
		t.Fatal(err)
	}
	for _, key := range []string{"field.name", "error.required", "notice.due", "document.title", "reference.open"} {
		a, err := sw.Text(key, map[string]string{"name": "A"})
		b, err2 := en.Text(key, map[string]string{"name": "A"})
		if err != nil || err2 != nil || a == b || a == "" {
			t.Fatal(key, a, b, err)
		}
	}
	if sw.Extend([]byte(`{"field.code":"Namba"}`), []string{"field.code", "field.title"}) == nil {
		t.Fatal("incomplete translation")
	}
	if _, err = Load("xx", "TZ", "UTC", 2); err == nil {
		t.Fatal("missing language")
	}
}

func TestReviewedClientLabels(t *testing.T) {
	base, err := Load("sw", "TZ", "Africa/Dar_es_Salaam", 7)
	if err != nil {
		t.Fatal(err)
	}
	data := map[string]map[string]string{
		"en": {"claim.title": "Claim for {{.name}}", "claim.send": "Submit"},
		"sw": {"claim.title": "Dai la {{.name}}", "claim.send": "Wasilisha"},
	}
	pack, err := base.WithCatalogue(data)
	if err != nil {
		t.Fatal(err)
	}
	labels, err := pack.Labels([]string{"claim.title", "field.name"}, map[string]string{"name": "{{.other}}"})
	if err != nil || len(labels) != 2 || labels["field.name"] != "Jina" || labels["claim.title"] != "Dai la {{.other}}" {
		t.Fatal(labels, err)
	}
	data["sw"]["claim.send"] = "changed"
	labels["field.name"] = "changed"
	if name, _ := pack.Text("field.name", nil); name != "Jina" {
		t.Fatal(name)
	}
	if send, _ := pack.Text("claim.send", nil); send != "Wasilisha" {
		t.Fatal(send)
	}
	if _, err := base.Text("claim.send", nil); err == nil {
		t.Fatal("changed base")
	}
	for _, keys := range [][]string{nil, {"claim.send", "claim.send"}, {"unknown"}, {"claim.title"}} {
		if _, err := pack.Labels(keys, nil); err == nil {
			t.Fatal(keys)
		}
	}
	for _, text := range []string{"{{.other}}", "{{if .name}}", "{{.name}", "{{.name}}{{.name}}", " "} {
		data["sw"]["claim.title"] = text
		if _, err := base.WithCatalogue(data); err == nil {
			t.Fatal(text)
		}
	}
	for _, key := range []string{"field.name", "constructor", "claim..title"} {
		if _, err := base.WithCatalogue(map[string]map[string]string{"en": {key: "A"}, "sw": {key: "B"}}); err == nil {
			t.Fatal(key)
		}
	}
	for _, invalid := range []map[string]map[string]string{nil, {"en": data["en"]}, {"en": {"claim.send": "Send"}, "sw": {"claim.add": "Ongeza"}}, {"en": {}, "sw": {}, "xx": {}}} {
		if _, err := base.WithCatalogue(invalid); err == nil {
			t.Fatal(invalid)
		}
	}
	for _, code := range []string{"", "tzs", "$", "AAA1"} {
		if pack.Money(1, code, 2) != "" {
			t.Fatal(code)
		}
	}
}
