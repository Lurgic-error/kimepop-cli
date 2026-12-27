package scaffold

import (
	"strings"
	"testing"
)

func TestGeneratedPagingContract(t *testing.T) {
	startProject(t)
	run(t, true, "m", "asset", "-f", "name:string!,count:string")
	paths := property(t, document(t), "paths")
	list := property(t, paths, "/api/v1/assets", "get")
	params := list["parameters"].([]any)
	var preference, filter bool
	for _, v := range params {
		p := v.(object)
		if p["in"] == "header" && p["name"] == "Prefer" && property(t, p, "schema")["example"] == "count=none" {
			preference = true
		}
		if p["in"] == "query" && p["name"] == "count" {
			filter = true
		}
	}
	if !preference || !filter {
		t.Errorf("list preference %t, count field %t", preference, filter)
	}
	responses := property(t, list, "responses", "200")
	property(t, responses, "headers", "Preference-Applied")
	meta := property(t, responses, "content", "application/json", "schema", "properties", "meta")
	for _, key := range []string{"page", "limit", "hasNext", "hasPrev", "total", "pages"} {
		property(t, meta, "properties", key)
	}
	for _, value := range meta["required"].([]any) {
		if value == "total" || value == "pages" {
			t.Error("fast list must be able to omit totals")
		}
	}
	if !strings.Contains(read(t, "docs/API.md"), "count=none") {
		t.Error("missing list usage")
	}
}
