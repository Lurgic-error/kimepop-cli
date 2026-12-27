package gui

import (
	"encoding/json"
	"os"
	"testing"
)

func TestDesignerFixture(t *testing.T) {
	raw, err := os.ReadFile("../examples/designer/collaboration.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct{ Architecture json.RawMessage }
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	var a architectureDocument
	if err = json.Unmarshal(fixture.Architecture, &a); err != nil {
		t.Fatal(err)
	}
	services := []map[string]any{}
	for _, s := range a.Services {
		owns := []string{}
		for _, m := range a.Resources {
			if m.Service == s.Name {
				owns = append(owns, m.Name)
			}
		}
		services = append(services, map[string]any{"name": s.Name, "owns": owns})
	}
	files, err := architectureFiles(services, fixture.Architecture)
	if err != nil || len(files) != 1 {
		t.Fatal("Documented edges must round-trip without generated clients", err)
	}
	var original, round any
	json.Unmarshal(fixture.Architecture, &original)
	json.Unmarshal(files["project.kimepop.json"], &round)
	x, _ := json.Marshal(original)
	y, _ := json.Marshal(round)
	if string(x) != string(y) {
		t.Fatal("changed project")
	}
}
