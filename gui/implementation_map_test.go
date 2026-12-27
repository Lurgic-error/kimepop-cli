package gui

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestImplementationEvidenceIsDataOnly(t *testing.T) {
	const project = `{"version":1,"project":{"id":"11111111-1111-4111-8111-111111111111","name":"Trade","description":"","version":"1.0.0","profile":"business"},"services":[{"id":"11111111-1111-4111-8111-111111111112","name":"store","label":"Store","owner":"","unit":"store","domains":[],"x":40,"y":60,"archived":false}],"resources":[{"id":"11111111-1111-4111-8111-111111111113","service":"store","name":"sale","archived":false,"fields":{}}],"integrations":[],"requirements":[{"id":"Returns.1","service":"store","module":"sale","operation":"","workflow":"","rule":"","test":"","owner":"Trade","criteria":"A reviewer approves each return.","implementation":`
	const digest = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	parse := func(runtime, link string) (map[string][]byte, error) {
		return architectureFiles([]map[string]any{{"name": "store", "runtime": runtime, "database": "sqlite", "owns": []string{"sale"}}}, []byte(project+link+"}]}"))
	}
	for runtime, path := range map[string]string{"go": "internal/modules/sale/hooks.go", "node": "src/modules/sale/policies/sale.policy.js"} {
		file := `{"path":"` + path + `","sha256":"` + digest + `"}`
		link := `{"kind":"policy","dependency":"","files":[` + file + `]}`
		files, err := parse(runtime, link)
		if err != nil || len(files) != 1 {
			t.Fatalf("%s implementation link must survive without copying code: %v", runtime, err)
		}
		var before, after any
		if json.Unmarshal([]byte(project+link+"}]}"), &before) != nil || json.Unmarshal(files["project.kimepop.json"], &after) != nil || !reflect.DeepEqual(before, after) {
			t.Fatal("altered source declaration")
		}
		for _, bad := range []string{
			"null", "{}", strings.Replace(link, path, "../policy.go", 1), strings.Replace(link, path, "core/secret.txt", 1),
			strings.Replace(link, path, strings.Replace(path, "/sale/", "/other/", 1), 1),
			strings.Replace(link, digest, "invalid", 1), strings.Replace(link, file, file+","+file, 1), strings.Replace(link, "policy", "shell", 1),
			strings.Replace(link, `"dependency":""`, `"dependency":"unknown"`, 1),
			strings.Replace(link, `"files":`, `"command":"unsupported","files":`, 1),
		} {
			if _, err := parse(runtime, bad); err == nil {
				t.Errorf("accepted invalid implementation %s", bad)
			}
		}
	}
}
