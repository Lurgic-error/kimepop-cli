package process

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestReferenceRegister(t *testing.T) {
	at := instant("2026-02-01T00:00:00Z")
	author := Principal{ID: "writer", Tenant: "one", Permissions: []string{"codes:propose", "codes:approve"}}
	reviewer := Principal{ID: "reviewer", Tenant: "one", Permissions: []string{"codes:approve", "codes:read", "codes:usage", "codes:export"}}
	reader := Principal{ID: "viewer", Tenant: "one", Permissions: []string{"codes:read"}}
	h := History[Register]{Resource: "codes", Tenant: "one"}
	valid := Interval{From: at}
	csv := "code,parent,label,order,active\nROOT,,Group,0,true\nB,ROOT,Beta,10,true\nA,ROOT,Alpha,40,true\nC,ROOT,Other,1,false\n"
	bad := []string{strings.Replace(csv, "B,ROOT", "B,absent", 1), strings.Replace(csv, "B,ROOT", "B,B", 1), strings.Replace(csv, "A,ROOT", "B,ROOT", 1), strings.Replace(csv, "Beta", "=SUM()", 1), strings.Replace(csv, "Group", "", 1), strings.Replace(csv, "true", "bad", 1), strings.Replace(csv, "ROOT,,", "ROOT,C,", 1)}
	for _, s := range bad {
		if _, err := ReadRegister(strings.NewReader(s)); err == nil {
			t.Fatal("accepted invalid register")
		}
	}
	catalog, err := ReadRegister(strings.NewReader(csv))
	if err != nil {
		t.Fatal(err)
	}
	if err = catalog.Propose(&h, author, at, valid, 0, "init"); err != nil {
		t.Fatal(err)
	}
	if _, err = Codes(h, reader, at, at); err == nil {
		t.Fatal("draft exposed")
	}
	if h.Review(author, at, true, "approve") == nil {
		t.Fatal("maker checker")
	}
	if err = h.Review(reviewer, at, true, "adopt"); err != nil {
		t.Fatal(err)
	}
	api, err := Codes(h, reader, at, at)
	if err != nil || api.Version != 1 || api.SchemaVersion != 1 || len(api.Items) != 3 || api.Items[1].Code != "B" || api.Items[2].Parent != "ROOT" {
		t.Fatal(api, err)
	}
	if _, ok := api.Lookup("C"); ok {
		t.Fatal("inactive code returned")
	}
	if a, ok := api.Lookup("A"); !ok || a.Label != "Alpha" {
		t.Fatal(a)
	}
	raw, _ := json.Marshal(api)
	if strings.Contains(string(raw), "reviewer") || !strings.Contains(string(raw), `"schemaVersion":1`) {
		t.Fatal("contract")
	}
	wrong := reader
	wrong.Tenant = "two"
	if _, err := Codes(h, wrong, at, at); err == nil {
		t.Fatal("tenant isolation")
	}
	if _, err := ExportRegister(h, reader, at, at); err == nil {
		t.Fatal("export bypass")
	}
	data, err := ExportRegister(h, reviewer, at, at)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := ReadRegister(strings.NewReader(data))
	if err != nil || len(restored) != 4 {
		t.Fatal("round trip", err)
	}
	delete(restored, "B")
	tomorrow := at.Add(24 * time.Hour)
	if err = restored.Propose(&h, author, tomorrow, valid, 1, "remove B"); err != nil {
		t.Fatal(err)
	}
	if _, err = Usage(h, reader, Dependencies{Tenant: "one", Resource: "codes", Counts: map[string]int{"B": 1}}); err == nil {
		t.Fatal("usage bypass")
	}
	if err = h.Review(reviewer, tomorrow, true, "skip dependency check"); err == nil {
		t.Fatal("missing dependencies")
	}
	usage := Dependencies{Tenant: "one", Resource: "codes", Counts: map[string]int{"A": 2, "B": 1}}
	if err = ApproveRegister(&h, reviewer, tomorrow, "approve", usage); err == nil {
		t.Fatal("in use")
	}
	if report, err := Usage(h, reviewer, usage); err != nil || report["B"] != 1 {
		t.Fatal(report, err)
	}
	delete(usage.Counts, "B")
	if err = ApproveRegister(&h, reviewer, tomorrow, "amend", usage); err != nil {
		t.Fatal(err)
	}
	next, err := Codes(h, reader, tomorrow, tomorrow)
	if err != nil || next.Version != 2 || len(next.Items) != 2 {
		t.Fatal(next, err)
	}
}

func TestScheduledRegisterReplacement(t *testing.T) {
	at := instant("2026-02-01T00:00:00Z")
	later := at.AddDate(0, 1, 0)
	author := Principal{ID: "a", Tenant: "one", Permissions: []string{"codes:propose"}}
	reviewer := Principal{ID: "b", Tenant: "one", Permissions: []string{"codes:approve", "codes:usage"}}
	h := History[Register]{Resource: "codes", Tenant: "one"}
	usage := Dependencies{Tenant: "one", Resource: "codes", Counts: map[string]int{}}
	for i, valid := range []Interval{{at, later}, {From: later}} {
		code := []string{"A", "B"}[i]
		r := Register{code: Entry{Code: code, Label: code, Active: true}}
		if err := r.Propose(&h, author, at, valid, 0, "publish"); err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			if err := ApproveRegister(&h, reviewer, at, "accept", usage); err != nil {
				t.Fatal(err)
			}
			continue
		}
		usage.Counts["A"] = 1
		if h.Review(reviewer, at, true, "bypass") == nil {
			t.Fatal("scheduled change bypassed dependency guard")
		}
		if ApproveRegister(&h, reviewer, at, "accept", usage) == nil {
			t.Fatal("scheduled change removed active reference")
		}
	}
}
