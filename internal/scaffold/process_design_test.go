package scaffold

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestProcessDesign(t *testing.T) {
	startProject(t)
	run(t, true, "workflow", "design", "designer.html", "--dry-run")
	if _, err := os.Stat("designer.html"); !os.IsNotExist(err) {
		t.Fatal("wrote preview")
	}
	run(t, true, "workflow", "design", "designer.html")
	html := read(t, "designer.html")
	mustContain(t, html, "Content-Security-Policy", "Add stage", "Add review group", "Download JSON", "Move up", "Remove", "quorum")
	if strings.Contains(html, "innerHTML") || strings.Contains(html, "<script src") {
		t.Fatal("external content")
	}
	write(t, "designer.html", "owned")
	run(t, false, "workflow", "design", "designer.html")
	if read(t, "designer.html") != "owned" {
		t.Fatal("overwrote page")
	}
	run(t, false, "workflow", "design", "../unsafe.html")
	raw := `{"name":"order","version":3,"stages":[{"id":"first","groups":[{"id":"desk","permission":"order:read","quorum":1}]},{"id":"second","groups":[{"id":"legal","permission":"order:approve","quorum":1}]}]}`
	write(t, "input.json", raw)
	write(t, "facts.json", "{}")
	run(t, true, "workflow", "validate", "input.json")
	mustContain(t, run(t, true, "workflow", "simulate", "input.json", "facts.json"), "legal", "desk")
	xml := run(t, true, "workflow", "export-bpmn", "input.json")
	mustContain(t, xml, "sequenceFlow", "userTask", "startEvent", "endEvent")
	write(t, "order.bpmn", xml)
	got := run(t, true, "workflow", "import-bpmn", "order.bpmn")
	var dst any
	if json.Unmarshal([]byte(got), &dst) != nil {
		t.Fatal("invalid import")
	}
	write(t, "round.json", got)
	if again := run(t, true, "workflow", "export-bpmn", "round.json"); again != xml {
		t.Fatal("unstable round-trip")
	}
	write(t, "order.bpmn", strings.Replace(xml, "userTask", "serviceTask", 1))
	run(t, false, "workflow", "import-bpmn", "order.bpmn")
	write(t, "input.json", strings.Replace(raw, "quorum\":1", "quorum\":2", 1))
	run(t, false, "workflow", "export-bpmn", "input.json")
	write(t, "input.json", strings.Replace(raw, "quorum\":1", "quorum\":0", 1))
	run(t, false, "workflow", "validate", "input.json")
}
