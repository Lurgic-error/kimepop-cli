package scaffold

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"go/format"
	"io"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

var pathToken = regexp.MustCompile(`\{([A-Za-z][A-Za-z0-9_]*)\}`)

func (p project) testKit(o options, out io.Writer) error {
	if err := p.resolve(); err != nil {
		return err
	}
	files := plan{}
	var models []schema.Module
	var items []object
	for _, key := range slices.Sorted(maps.Keys(p.modules)) {
		m := p.modules[key]
		models = append(models, m)
		for _, r := range m.Routes {
			id := operationID(m, r)
			if !nameRE.MatchString(id) {
				return fmt.Errorf("unsupported request name %s", id)
			}
			url := "{{baseURL}}" + pathToken.ReplaceAllString(r.Path, "{{$1}}")
			items = append(items, object{"name": id, "request": object{"method": r.Method, "url": url, "description": "Requires " + r.Permission}})
			name := "testing/bruno/" + id + ".bru"
			files[name] = fileData(fmt.Appendf(nil, "meta {\n  name: %s\n  type: http\n  seq: %d\n}\n\n%s {\n  url: %s\n  body: none\n  auth: inherit\n}\n", id, len(items), strings.ToLower(r.Method), url))
		}
	}
	files["testing/bruno/bruno.json"] = fileData(pretty(object{"version": "1", "name": p.Name, "type": "collection", "ignore": []string{"node_modules", ".git"}}))
	files["testing/postman.json"] = fileData(pretty(object{"info": object{"name": p.Name, "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"}, "variable": []object{{"key": "baseURL", "value": "http://127.0.0.1:3000"}}, "item": items}))
	// Dependency files belong to the service after creation. Never combine
	// a custom module with an unrelated set of checksums.
	const toolMod = "testing/containers/go.mod"
	const toolSum = "testing/containers/go.sum"
	fresh := true
	for _, name := range []string{toolMod, toolSum} {
		if info, err := os.Lstat(filepath.Join(p.root, name)); err == nil {
			if !info.Mode().IsRegular() {
				return errors.New("invalid container dependency file")
			}
			fresh = false
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	if fresh {
		files[toolMod] = fileData(bytes.ReplaceAll(asset(projectAssets+"container.mod.tmpl"), []byte("{{PROJECT}}"), []byte(p.Name)))
		files[toolSum] = fileData(asset(projectAssets + "container.sum.tmpl"))
	}
	for name, template := range map[string]string{"testing/containers/restore_test.go": "container_test.go", "testing/self-hosted.sh": "ci.sh", "testing/mutate.sh": "mutate.sh", "testing/k6.js": "k6.js", "internal/application/assurance_gen_test.go": "assurance.go", "internal/modules/integrity_gen_test.go": "integrity.go"} {
		data := asset(projectAssets + template + ".tmpl")
		if strings.HasSuffix(name, ".go") {
			data = bytes.ReplaceAll(data, []byte(source), []byte("kimepop.local/"+p.Name))
			data = bytes.ReplaceAll(data, []byte("{{MODELS}}"), fmt.Appendf(nil, "%q", pretty(models)))
			var err error
			data, err = format.Source(append([]byte(banner), data...))
			if err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
		}
		files[name] = fileData(data)
	}
	const state = ".kimepop/testing.json"
	previous := map[string]string{}
	raw, err := os.ReadFile(filepath.Join(p.root, state))
	if err == nil {
		if schema.CheckJSON(raw) != nil || json.Unmarshal(raw, &previous) != nil || previous == nil {
			return errors.New("invalid test kit state")
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	hashes := maps.Clone(previous)
	for name, f := range files {
		old, err := os.ReadFile(filepath.Join(p.root, name))
		if !os.IsNotExist(err) && (err != nil || contentHash(old) != previous[name]) {
			return fmt.Errorf("local test file requires review: %s", name)
		}
		hashes[name] = contentHash(f.data)
	}
	for k := range previous {
		if _, ok := files[k]; !ok && k != toolMod && k != toolSum {
			fmt.Fprintln(out, "review obsolete test file", k)
		}
	}
	files[state] = fileData(pretty(hashes))
	return files.apply(p.root, "testkit", o, out)
}
