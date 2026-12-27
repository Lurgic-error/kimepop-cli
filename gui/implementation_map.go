package gui

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
)

// Portable source links carry a digest and an already-scoped name. This code
// must never open that name or turn an import into a source installation.
var (
	linkPath       = regexp.MustCompile("^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)*$")
	linkGo         = regexp.MustCompile(`^((internal|cmd|pkg)/.+|main)\.go$`)
	linkNode       = regexp.MustCompile(`^(src/.+|app|index|server)\.(js|mjs|cjs|ts)$`)
	linkDigest     = regexp.MustCompile("^[a-f0-9]{64}$")
	excludedSource = regexp.MustCompile(`(^|/)(_generated|node_modules|vendor|coverage|dist|build|fixtures)(/|$)|^(internal|src)/core/|(_gen(_test)?\.go|\.d\.ts)$`)
)

func linkedPathOK(name, runtime, service, module string, owned map[string]string) bool {
	if len(name) > 512 || !linkPath.MatchString(name) || strings.Contains(name, "..") || excludedSource.MatchString(name) {
		return false
	}
	if !(runtime == "go" && linkGo.MatchString(name) || runtime == "node" && linkNode.MatchString(name)) {
		return false
	}
	for _, prefix := range []string{"internal/modules/", "internal/domain/", "internal/application/", "src/modules/"} {
		relative, found := strings.CutPrefix(name, prefix)
		if !found || !strings.Contains(relative, "/") {
			continue
		}
		for {
			i := strings.LastIndexByte(relative, '/')
			if i < 0 {
				break
			}
			relative = relative[:i]
			if owned[service+"/"+relative] == service {
				return module == "" || module == relative
			}
		}
		return prefix == "internal/application/"
	}
	return true
}

func linkedDependency(doc *architectureDocument, service, dep string) bool {
	if dep == "" {
		return true
	}
	for _, link := range doc.Integrations {
		id, idOK := link["id"].(string)
		version, vOK := link["version"].(float64)
		if idOK && vOK && (link["source"] == service || link["target"] == service) &&
			dep == "integration:"+id+"@"+strconv.FormatFloat(version, 'f', -1, 64) {
			return true
		}
	}
	if doc.Relations != nil {
		for _, s := range doc.Services {
			if s.Name != service {
				continue
			}
			for _, link := range *doc.Relations {
				if id, ok := link["id"].(string); ok && dep == "relation:"+id && (link["from"] == s.ID || link["to"] == s.ID) {
					return true
				}
			}
		}
	}
	return false
}

func checkImplementation(raw json.RawMessage, doc *architectureDocument, profile map[string]any, owned map[string]string, service, module string) bool {
	var link map[string]any
	if json.Unmarshal(raw, &link) != nil || len(link) != 3 {
		return false
	}
	switch link["kind"] {
	case "policy", "rule", "workflow", "action", "integration", "startup", "other":
	default:
		return false
	}
	dep, ok := link["dependency"].(string)
	if !ok || !linkedDependency(doc, service, dep) {
		return false
	}
	files, ok := link["files"].([]any)
	if !ok || len(files) == 0 {
		return false
	}
	runtime, _ := profile["runtime"].(string)
	seen := map[string]bool{}
	for _, item := range files {
		entry, ok := item.(map[string]any)
		if !ok || len(entry) != 2 {
			return false
		}
		path, _ := entry["path"].(string)
		sha, _ := entry["sha256"].(string)
		if !linkDigest.MatchString(sha) || seen[path] || !linkedPathOK(path, runtime, service, module, owned) {
			return false
		}
		seen[path] = true
	}
	return true
}
