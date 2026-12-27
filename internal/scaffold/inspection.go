package scaffold

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"go.yaml.in/yaml/v3"
)

func (p project) inspectProject(cmd string, o options, out io.Writer) error {
	if err := p.resolve(); err != nil {
		return err
	}
	enc := json.NewEncoder(out)
	keys := slices.Sorted(maps.Keys(p.modules))
	switch cmd {
	case "validate":
		return enc.Encode(object{"valid": true, "modules": keys})
	case "inspect":
		return enc.Encode(object{"project": p.Name, "database": p.Database, "enterprise": p.Enterprise, "iam": p.iam, "modules": keys, "generator": version})
	case "fmt", "spec-migrate":
		return p.formatSources(o.dry, cmd == "spec-migrate", out)
	case "routes":
		routes := []object{}
		for _, k := range keys {
			for _, r := range p.modules[k].Routes {
				routes = append(routes, object{"module": k, "method": r.Method, "path": r.Path, "action": r.Action, "permission": r.Permission})
			}
		}
		return enc.Encode(routes)
	case "graph":
		edges := []object{}
		for _, k := range keys {
			m := p.modules[k]
			for _, name := range slices.Sorted(maps.Keys(m.Fields)) {
				f := m.Fields[name]
				if f.To != "" {
					edges = append(edges, object{"from": k, "field": name, "to": f.To})
				}
			}
		}
		if o.dot {
			fmt.Fprintln(out, "digraph modules {")
			for _, name := range keys {
				fmt.Fprintf(out, "  %q;\n", name)
			}
			for _, e := range edges {
				fmt.Fprintf(out, "  %q -> %q [label=%q];\n", e["from"], e["to"], e["field"])
			}
			_, err := fmt.Fprintln(out, "}")
			return err
		}
		return enc.Encode(object{"nodes": keys, "edges": edges})
	case "diff", "plan":
		files, err := p.render("generate", "", false, false)
		if err != nil {
			return err
		}
		var buf strings.Builder
		if err := files.apply(p.root, "generate", options{dry: true}, &buf); err != nil {
			return err
		}
		changes := []object{}
		for line := range strings.Lines(buf.String()) {
			fields := strings.SplitN(strings.TrimSpace(line), " ", 3)
			if len(fields) != 3 {
				return fmt.Errorf("invalid generation plan")
			}
			name := fields[2]
			item := object{"operation": fields[1], "path": name}
			if cmd == "diff" {
				if fields[1] == "update" {
					prior, err := os.ReadFile(filepath.Join(p.root, name))
					if err != nil {
						return err
					}
					item["before"] = contentHash(prior)
				}
				item["after"] = contentHash(files[name].data)
			}
			changes = append(changes, item)
		}
		return enc.Encode(object{"command": "generate", "changes": changes})
	}
	return fmt.Errorf("unknown inspection command")
}

// Format the source documents without flattening imports, expanding shorthand
// or changing JSON key order (which determines the implicit display field).
func (p project) formatSources(dry, migrate bool, out io.Writer) error {
	root, err := os.OpenRoot(p.root)
	if err != nil {
		return err
	}
	defer root.Close()
	changes := map[string][]byte{}
	err = filepath.WalkDir(filepath.Join(p.root, "internal/modules"), func(file string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !specName(d.Name()) {
			return nil
		}
		if !d.Type().IsRegular() {
			return fmt.Errorf("invalid specification file")
		}
		name, err := filepath.Rel(p.root, file)
		if err != nil {
			return err
		}
		raw, err := root.ReadFile(name)
		if err != nil {
			return err
		}
		var buf bytes.Buffer
		if filepath.Ext(name) == ".json" {
			source := bytes.TrimSpace(raw)
			if migrate {
				var fields map[string]json.RawMessage
				if err := json.Unmarshal(raw, &fields); err != nil {
					return err
				}
				if fields["specVersion"] != nil {
					return nil
				}
				source = append([]byte(`{"specVersion":1,`), source[1:]...)
			}
			if err = json.Indent(&buf, source, "", "  "); err != nil {
				return err
			}
			buf.WriteByte('\n')
		} else {
			doc, err := readYAML(raw)
			if err != nil {
				return err
			}
			if migrate {
				root := doc.Content[0]
				for i := 0; i < len(root.Content); i += 2 {
					if root.Content[i].Value == "specVersion" {
						return nil
					}
				}
				root.Content = append(root.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: "specVersion"}, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!int", Value: "1"})
			}
			enc := yaml.NewEncoder(&buf)
			enc.SetIndent(2)
			if err = enc.Encode(doc); err != nil {
				return err
			}
			if err = enc.Close(); err != nil {
				return err
			}
		}
		if !bytes.Equal(raw, buf.Bytes()) {
			changes[name] = buf.Bytes()
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, name := range slices.Sorted(maps.Keys(changes)) {
		if dry {
			fmt.Fprintln(out, "would format", name)
			continue
		}
		info, err := root.Lstat(name)
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("unsafe path %s", name)
		}
		if err := replaceSource(root, name, info.Mode().Perm(), changes[name]); err != nil {
			return err
		}
		fmt.Fprintln(out, "formatted", name)
	}
	return nil
}

func replaceSource(root *os.Root, name string, mode os.FileMode, data []byte) error {
	return replaceSourceChecked(root, name, mode, data, nil)
}

func replaceSourceChecked(root *os.Root, name string, mode os.FileMode, data []byte, check func() error) error {
	tmp := name + "." + rand.Text()
	f, err := root.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	_, err = f.Write(data)
	if err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if check != nil {
		if err := check(); err != nil {
			return err
		}
	}
	return root.Rename(tmp, name)
}
