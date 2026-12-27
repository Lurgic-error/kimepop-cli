package scaffold

import (
	"bytes"
	"errors"
	"fmt"
	"go/parser"
	"go/token"
	"io"
	"os"
	"strconv"
	"strings"

	"golang.org/x/mod/semver"
)

type relocation struct{ from, to, module string }

func planRelocation(src, dst string, o options, base, next map[string]string, out io.Writer) (relocation, error) {
	var r relocation
	if o.rename == "" && o.move == "" {
		return r, nil
	}
	invalid := errors.New("expected one valid service rename or module transfer in the proposed manifest")
	if o.move != "" && o.rename != "" {
		return r, invalid
	}
	existing, err := serviceInventory(src)
	if err != nil {
		return r, err
	}
	proposed, err := serviceInventory(dst)
	if err != nil {
		return r, err
	}
	if o.rename != "" {
		r.from, r.to, _ = strings.Cut(o.rename, "=")
		a, b := existing[r.from], proposed[r.to]
		if a.Name == "" || b.Name == "" || existing[r.to].Name != "" || proposed[r.from].Name != "" || a.DatabaseName != b.DatabaseName || a.Database != b.Database || a.Runtime != b.Runtime || semver.Compare(a.ContractVersion, b.ContractVersion) > 0 {
			return r, invalid
		}
		fmt.Fprintln(out, "rename service", r.from, "to", r.to)
	} else {
		source, to, _ := strings.Cut(o.move, "=")
		r.from, r.module, _ = strings.Cut(source, "/")
		r.to = to
		if !nameRE.MatchString(r.module) || existing[r.from].Runtime != "go" || proposed[r.from].Runtime != "go" || existing[r.to].Runtime != "go" || proposed[r.to].Runtime != "go" {
			return r, invalid
		}
		file := "services/" + r.from + "/internal/modules/" + r.module + "/module_gen.go"
		target := r.redirect(file)
		if base[file] == "" || next[file] != "" || base[target] != "" || next[target] == "" {
			return r, invalid
		}
		fmt.Fprintln(out, "move module", source, "to", r.to)
	}
	return r, nil
}

func (r relocation) redirect(file string) string {
	if r.from == "" {
		return file
	}
	rel, ok := strings.CutPrefix(file, "services/"+r.from+"/")
	if !ok {
		return file
	}
	if r.module != "" {
		selected := false
		for _, prefix := range []string{"internal/modules/", "internal/domain/"} {
			root := prefix + r.module
			if rel == root || strings.HasPrefix(rel, root+"/") {
				selected = true
			}
		}
		if !selected {
			return file
		}
	}
	return "services/" + r.to + "/" + rel
}

// Rewrite import literals only. Do not change application strings, policy
// names, comments or records. The caller must review cross-service references.
func (r relocation) rewriteImports(file string) error {
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	fset := token.NewFileSet()
	tree, err := parser.ParseFile(fset, file, data, parser.ImportsOnly)
	if err != nil {
		return err
	}
	var out bytes.Buffer
	last := 0
	for _, spec := range tree.Imports {
		value, err := strconv.Unquote(spec.Path.Value)
		if err != nil {
			return err
		}
		if path, ok := strings.CutPrefix(value, "kimepop.local/"+r.from+"/"); ok {
			start, end := fset.PositionFor(spec.Path.Pos(), false).Offset, fset.PositionFor(spec.Path.End(), false).Offset
			out.Write(data[last:start])
			out.WriteString(strconv.Quote("kimepop.local/" + r.to + "/" + path))
			last = end
		}
	}
	if last == 0 {
		return nil
	}
	out.Write(data[last:])
	return os.WriteFile(file, out.Bytes(), 0600)
}
