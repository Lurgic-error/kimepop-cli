// Package contractgen compiles bounded, local JSON service contracts.
package contractgen

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type object = map[string]any

func obj(v any) object       { o, _ := v.(object); return o }
func str(v any) string       { s, _ := v.(string); return s }
func keys(o object) []string { return slices.Sorted(maps.Keys(o)) }
func encoded(v any) string   { raw, _ := json.Marshal(v); return string(raw) }

type reader struct {
	root   *os.Root
	docs   map[string]any
	budget int
	active map[string]bool
}

func read(file string) (object, error) {
	root, err := os.OpenRoot(filepath.Dir(file))
	if err != nil {
		return nil, err
	}
	defer root.Close()
	r := reader{root: root, docs: map[string]any{}, budget: 16 << 20, active: map[string]bool{}}
	result, err := r.reference(filepath.Base(file), "", 0)
	if err != nil {
		return nil, err
	}
	if obj(result) == nil {
		return nil, errors.New("expected contract object")
	}
	return obj(result), nil
}

func (r *reader) reference(file, pointer string, depth int) (any, error) {
	if !fs.ValidPath(file) || strings.ContainsAny(file, "\\:%?#") || pointer != "" && !strings.HasPrefix(pointer, "/") {
		return nil, errors.New("expected local JSON reference")
	}
	key := file + "#" + pointer
	if r.active[key] {
		return nil, errors.New("recursive contract reference")
	}
	r.active[key] = true
	defer delete(r.active, key)
	doc, ok := r.docs[file]
	if !ok {
		if r.root == nil {
			return nil, errors.New("expected self-contained contract")
		}
		info, err := r.root.Lstat(file)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 4<<20 || len(r.docs) >= 64 {
			return nil, errors.New("invalid referenced contract file")
		}
		raw, err := r.root.ReadFile(file)
		if err != nil || schema.CheckJSON(raw) != nil {
			return nil, errors.New("invalid contract JSON")
		}
		r.budget -= len(raw)
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if err = decoder.Decode(&doc); err != nil {
			return nil, err
		}
		r.docs[file] = doc
	}
	if pointer != "" {
		for _, token := range strings.Split(pointer[1:], "/") {
			name := strings.NewReplacer("~1", "/", "~0", "~").Replace(token)
			doc, ok = obj(doc)[name]
			if !ok {
				return nil, errors.New("unresolved local reference")
			}
		}
	}
	return r.expand(file, doc, depth+1)
}

func (r *reader) expand(file string, v any, depth int) (any, error) {
	r.budget -= 8
	if depth > 64 || r.budget < 0 {
		return nil, errors.New("contract expansion limit exceeded")
	}
	switch a := v.(type) {
	case object:
		if ref, found := a["$ref"]; found {
			if len(a) != 1 || str(ref) == "" {
				return nil, errors.New("invalid reference or unsupported siblings")
			}
			other, pointer, _ := strings.Cut(str(ref), "#")
			if other != "" {
				if !fs.ValidPath(other) {
					return nil, errors.New("invalid reference path")
				}
				file = path.Join(path.Dir(file), other)
			}
			return r.reference(file, pointer, depth)
		}
		out := object{}
		for k, child := range a {
			r.budget -= len(k)
			value, err := r.expand(file, child, depth+1)
			if err != nil {
				return nil, err
			}
			out[k] = value
		}
		return out, nil
	case []any:
		out := make([]any, 0, len(a))
		for _, child := range a {
			value, err := r.expand(file, child, depth+1)
			if err != nil {
				return nil, err
			}
			out = append(out, value)
		}
		return out, nil
	case string:
		r.budget -= len(a)
	case json.Number:
		r.budget -= len(a)
	}
	return v, nil
}

func Run(args []string, dry bool, out io.Writer) error {
	if len(args) != 3 {
		return errors.New("expected contract generate FILE NEW_DIR, merge LEFT RIGHT or diff OLD NEW")
	}
	a, err := read(args[1])
	if err != nil {
		return err
	}
	files, err := compile(a)
	if err != nil {
		return err
	}
	if args[0] == "generate" {
		dest := args[2]
		if _, err := os.Lstat(dest); !os.IsNotExist(err) {
			return errors.New("expected new output directory")
		}
		if dry {
			fmt.Fprintln(out, "would generate", len(files), "files")
			return nil
		}
		stage, err := os.MkdirTemp(filepath.Dir(dest), ".contracts-*")
		if err != nil {
			return err
		}
		defer os.RemoveAll(stage)
		for name, data := range files {
			if err = os.WriteFile(filepath.Join(stage, name), data, 0644); err != nil {
				return err
			}
		}
		return os.Rename(stage, dest)
	}
	b, err := read(args[2])
	if err != nil {
		return err
	}
	if _, err = compile(b); err != nil {
		return err
	}
	key := "paths"
	if a["asyncapi"] != nil {
		key = "channels"
	}
	if a["openapi"] != b["openapi"] || a["asyncapi"] != b["asyncapi"] {
		return errors.New("incompatible document versions")
	}
	switch args[0] {
	case "diff":
		if !reflect.DeepEqual(a["security"], b["security"]) || !reflect.DeepEqual(obj(a["components"])["securitySchemes"], obj(b["components"])["securitySchemes"]) {
			return errors.New("authentication changed")
		}
		for _, name := range keys(obj(a[key])) {
			if !reflect.DeepEqual(obj(a[key])[name], obj(b[key])[name]) {
				return fmt.Errorf("removed or changed %s %q", key, name)
			}
		}
		fmt.Fprintln(out, "compatible", key)
		return nil
	case "merge":
		if key != "paths" || !reflect.DeepEqual(a["security"], b["security"]) || !reflect.DeepEqual(a["servers"], b["servers"]) {
			return errors.New("cannot combine contracts with different security or servers")
		}
		for _, group := range []string{"paths", "components"} {
			left := obj(a[group])
			if left == nil {
				left = object{}
				a[group] = left
			}
			for k, v := range obj(b[group]) {
				if old, ok := left[k]; ok && (group == "paths" || !reflect.DeepEqual(old, v)) {
					return fmt.Errorf("conflicting %s entry %q", group, k)
				}
				left[k] = v
			}
		}
		if _, err = compile(a); err != nil {
			return err
		}
		return json.NewEncoder(out).Encode(a)
	}
	return errors.New("unknown contract command")
}

// CompileLocal compiles a self-contained contract snapshot. Workspace
// generation must use the exact bytes published with the service and must
// never resolve references against the operator's current directory.
func CompileLocal(raw []byte) (map[string][]byte, error) {
	doc, err := ResolveLocal(raw)
	if err != nil {
		return nil, err
	}
	return compile(doc)
}

// ResolveLocal shares the compiler's bounded fragment resolver with workspace
// exporters. Callers still apply their own contract validation.
func ResolveLocal(raw []byte) (map[string]any, error) {
	if len(raw) > 4<<20 || schema.CheckJSON(raw) != nil {
		return nil, errors.New("invalid or oversized local contract")
	}
	var doc object
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return nil, err
	}
	const file = "contract.json"
	r := reader{docs: map[string]any{file: doc}, budget: 16<<20 - len(raw), active: map[string]bool{}}
	result, err := r.reference(file, "", 0)
	if err != nil {
		return nil, err
	}
	return obj(result), nil
}
