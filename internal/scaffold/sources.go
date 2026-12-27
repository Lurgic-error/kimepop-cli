package scaffold

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"go.yaml.in/yaml/v3"
)

func specName(name string) bool {
	for _, suffix := range []string{".spec.json", ".spec.yaml", ".spec.yml"} {
		if strings.HasSuffix(name, suffix) {
			return true
		}
	}
	return false
}

// Restrict YAML to the JSON data model. Do not expand aliases or interpret
// merge keys, tagged values, dates or binary objects as declarations.
func readYAML(raw []byte) (*yaml.Node, error) {
	dec := yaml.NewDecoder(bytes.NewReader(raw))
	var doc yaml.Node
	if err := dec.Decode(&doc); err != nil {
		return nil, err
	}
	if dec.Decode(new(yaml.Node)) != io.EOF {
		return nil, errors.New("expected one YAML document")
	}
	var visit func(*yaml.Node, int) error
	visit = func(n *yaml.Node, depth int) error {
		if depth > 96 || n.Anchor != "" || n.Kind == yaml.AliasNode || n.Style&yaml.TaggedStyle != 0 {
			return fmt.Errorf("line %d: unsupported YAML construct", n.Line)
		}
		if n.Kind == yaml.ScalarNode && !slices.Contains([]string{"!!str", "!!bool", "!!null", "!!int", "!!float"}, n.ShortTag()) {
			return fmt.Errorf("line %d: expected JSON scalar", n.Line)
		}
		keys := map[string]bool{}
		for i, c := range n.Content {
			if n.Kind == yaml.MappingNode && i%2 == 0 {
				k := strings.ToLower(c.Value)
				if c.Kind != yaml.ScalarNode || c.ShortTag() != "!!str" || keys[k] {
					return fmt.Errorf("line %d: duplicate or non-string key", c.Line)
				}
				keys[k] = true
			}
			if err := visit(c, depth+1); err != nil {
				return err
			}
		}
		return nil
	}
	if err := visit(&doc, 0); err != nil {
		return nil, err
	}
	return &doc, nil
}

type specReader struct {
	extensions extensions
	root       string
	stack      map[string]bool
	remaining  int
}

func readSpec(root, file string) (schema.Spec, error) {
	e, err := loadExtensions(root)
	if err != nil {
		return schema.Spec{}, err
	}
	return readSpecUsing(root, file, e)
}
func readSpecUsing(root, file string, e extensions) (schema.Spec, error) {
	reader := specReader{extensions: e, root: root, stack: map[string]bool{}, remaining: 64}
	raw, err := reader.resolve(file)
	if err != nil {
		return schema.Spec{}, err
	}
	return parseSpecWithTypes(raw, false, e)
}
func (s *specReader) resolve(file string) ([]byte, error) {
	s.remaining--
	if s.remaining < 0 || s.stack[file] || len(s.stack) > 12 {
		return nil, errors.New("cyclic or excessive specification imports")
	}
	s.stack[file] = true
	defer delete(s.stack, file)
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() {
		return nil, fmt.Errorf("invalid source %s", file)
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	if filepath.Ext(file) != ".json" {
		if len(raw) > 4<<20 {
			return nil, errors.New("YAML too large")
		}
		doc, err := readYAML(raw)
		if err != nil {
			return nil, err
		}
		raw, err = orderedJSON(doc.Content[0])
		if err != nil {
			return nil, err
		}
	}
	if err := schema.CheckJSON(raw); err != nil {
		return nil, err
	}
	var local map[string]json.RawMessage
	if err := json.Unmarshal(raw, &local); err != nil {
		return nil, err
	}
	if local["imports"] == nil && local["overrides"] == nil && local["specVersion"] == nil {
		return raw, nil
	}
	if version := local["specVersion"]; version != nil && string(version) != "1" {
		return nil, errors.New("unsupported specVersion")
	}
	var imports, overrides []string
	for k, v := range map[string]*[]string{"imports": &imports, "overrides": &overrides} {
		if raw := local[k]; raw != nil && (json.Unmarshal(raw, v) != nil || *v == nil) {
			return nil, fmt.Errorf("expected a list of strings for %s", k)
		}
		delete(local, k)
	}
	delete(local, "specVersion")
	out := map[string]json.RawMessage{}
	for _, name := range imports {
		if id, ok := strings.CutPrefix(name, "extension:"); ok {
			var part map[string]json.RawMessage
			if err := json.Unmarshal(s.extensions.manifests[id].Fragment, &part); err != nil || part == nil {
				return nil, fmt.Errorf("missing extension fragment %s", id)
			}
			s.extensions.used[id] = true
			if err := composeSpec(out, part, nil); err != nil {
				return nil, err
			}
			continue
		}
		ext := filepath.Ext(name)
		if filepath.Base(name) != name || strings.ContainsAny(name, "\\:") || !slices.Contains([]string{".yaml", ".yml", ".json"}, ext) {
			return nil, errors.New("expected a local fragment name")
		}
		dir := filepath.Join(s.root, "specs")
		if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
			return nil, errors.New("expected local specs directory")
		}
		fragment, err := s.resolve(filepath.Join(dir, name))
		if err != nil {
			return nil, fmt.Errorf("import %s: %w", name, err)
		}
		var part map[string]json.RawMessage
		if json.Unmarshal(fragment, &part) != nil || part == nil {
			return nil, errors.New("invalid fragment")
		}
		if err := composeSpec(out, part, nil); err != nil {
			return nil, err
		}
	}
	allowed := map[string]bool{}
	for _, k := range overrides {
		if allowed[k] {
			return nil, errors.New("duplicate override")
		}
		allowed[k] = true
	}
	if err := composeSpec(out, local, allowed); err != nil {
		return nil, err
	}
	if len(allowed) > 0 {
		return nil, errors.New("override did not replace an inherited declaration")
	}
	result, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	return result, schema.CheckJSON(result)
}

func composeSpec(dst, src map[string]json.RawMessage, allowed map[string]bool) error {
	for _, name := range slices.Sorted(maps.Keys(src)) {
		value := src[name]
		old, found := dst[name]
		if !found {
			dst[name] = value
			continue
		}
		if slices.Contains([]string{"fields", "validators", "customActions", "permissions", "relations"}, name) {
			var left, right map[string]json.RawMessage
			if json.Unmarshal(old, &left) != nil || json.Unmarshal(value, &right) != nil || left == nil || right == nil {
				return fmt.Errorf("invalid %s map", name)
			}
			for _, k := range slices.Sorted(maps.Keys(right)) {
				path := name + "." + k
				if _, ok := left[k]; ok && !allowed[path] {
					return fmt.Errorf("expected explicit override for %s", path)
				}
				if left[k] != nil {
					delete(allowed, path)
				}
				left[k] = right[k]
			}
			dst[name], _ = json.Marshal(left)
		} else {
			if !allowed[name] {
				return fmt.Errorf("expected explicit override for %s", name)
			}
			dst[name] = value
			delete(allowed, name)
		}
	}
	return nil
}

// The display default and the prefix of a compound index both depend on
// declaration order. Never route a YAML mapping through a Go map.
func orderedJSON(n *yaml.Node) ([]byte, error) {
	if n.Kind == yaml.ScalarNode {
		var v any
		if err := n.Decode(&v); err != nil {
			return nil, err
		}
		return json.Marshal(v)
	}
	var buf bytes.Buffer
	if n.Kind == yaml.MappingNode {
		buf.WriteByte('{')
	} else {
		buf.WriteByte('[')
	}
	for i, child := range n.Content {
		if n.Kind == yaml.MappingNode && i%2 == 1 {
			buf.WriteByte(':')
		} else if i > 0 {
			buf.WriteByte(',')
		}
		b, err := orderedJSON(child)
		if err != nil {
			return nil, err
		}
		buf.Write(b)
	}
	if n.Kind == yaml.MappingNode {
		buf.WriteByte('}')
	} else {
		buf.WriteByte(']')
	}
	return buf.Bytes(), nil
}
