package gui

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestPortableSetup(t *testing.T) {
	const prefix = `{"version":1,"project":{"id":"11111111-1111-4111-8111-111111111111","name":"Trade","description":"","version":"1.0.0","profile":"business"},"services":[{"id":"11111111-1111-4111-8111-111111111112","name":"store","label":"Store","owner":"","unit":"store","domains":[],"x":40,"y":60,"archived":false,"setup":`
	const suffix = `}],"resources":[],"integrations":[],"requirements":[]}`
	const profile = `{"name":"development","settings":["API_PREFIX","DATABASE_URL"],"checks":["tests","integration"]}`
	const raw = `{"version":1,"generator":"kimepop-go","database":"sqlite","environments":[` + profile + `,{"name":"production","settings":["AUTH_MODE"],"checks":[]}]}`
	services := []map[string]any{{"name": "store", "runtime": "go", "database": "sqlite", "owns": []string{}}}
	archive := func(setup string) (map[string][]byte, error) {
		return architectureFiles(services, []byte(prefix+setup+suffix))
	}
	for _, engine := range []string{"go", "node"} {
		services[0]["runtime"] = engine
		input := raw
		if engine == "node" {
			input = strings.Replace(input, "kimepop-go", "kimepop", 1)
		}
		files, err := archive(input)
		if err != nil || len(files) != 1 {
			t.Fatalf("missing %s service settings", engine)
		}
		var expected, got any
		if json.Unmarshal([]byte(prefix+input+suffix), &expected) != nil ||
			json.Unmarshal(files["project.kimepop.json"], &got) != nil || !reflect.DeepEqual(expected, got) {
			t.Fatal("service setup changed in transit")
		}
	}
	services[0]["runtime"] = "go"
	for i, bad := range []string{
		"null", "{}", strings.Replace(raw, `"version":1`, `"version":2`, 1),
		strings.Replace(raw, "kimepop-go", "kimepop", 1),
		strings.Replace(raw, "sqlite", "postgres", 1),
		strings.Replace(raw, "DATABASE_URL", "MONGO_URI", 1),
		strings.Replace(raw, "DATABASE_URL", "JWT_SECRET", 1),
		strings.Replace(raw, "DATABASE_URL", "API_PREFIX", 1),
		strings.Replace(raw, profile, profile+","+profile, 1),
		strings.Replace(raw, `"checks":[]`, `"checks":["tests"]`, 1),
		strings.Replace(raw, "integration", "deploy", 1),
		strings.Replace(raw, "integration", "tests", 1),
		strings.Replace(raw, `"name":"production"`, `"name":"production","values":{"PORT":"sample-value"}`, 1),
		strings.Replace(raw, `"settings":`, `"Settings":`, 1),
		strings.Replace(raw, `"API_PREFIX"`, `{"name":"API_PREFIX","value":"sample-value"}`, 1),
	} {
		if files, err := archive(bad); err == nil || files != nil || strings.Contains(err.Error(), "sample-value") {
			t.Errorf("unsafe setup %d", i)
		}
	}
}
