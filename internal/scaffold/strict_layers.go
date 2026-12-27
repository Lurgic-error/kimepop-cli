package scaffold

import (
	"bytes"
	"fmt"
	"go/format"
	"path"
	"strconv"
	"strings"
)

// Only the framework package moves. Generated use cases and their provider
// ports remain inside the business boundary. Exact import paths matter here:
// rewriting the entire prefix would move imports of application/<module>.
func strictLayers(files plan, module string) {
	from := []byte(strconv.Quote(module + "/internal/application"))
	to := []byte(strconv.Quote(module + "/internal/platform/application"))
	for name, f := range files {
		if !strings.HasSuffix(name, ".go") {
			continue
		}
		f.data = bytes.ReplaceAll(f.data, from, to)
		if path.Dir(name) == "internal/application" {
			delete(files, name)
			name = path.Join("internal/platform/application", path.Base(name))
		}
		files[name] = f
	}
	if _, ok := files["architecture_test.go"]; ok {
		test := asset(projectAssets + "strict_layers_test.go.tmpl")
		files["strict_layers_test.go"] = fileData(append([]byte(banner), bytes.ReplaceAll(test, []byte(source), []byte(module))...))
	}
}

func ownershipSource(ids []string) ([]byte, error) {
	var b strings.Builder
	b.WriteString(banner + `package domain

// Owns checks the local write boundary only. It grants no access.
type WorkflowID string
func (id WorkflowID) Owns() bool {
 switch id {
`)
	for _, id := range ids {
		fmt.Fprintf(&b, "case %q: return true\n", id)
	}
	b.WriteString("}\nreturn false\n}\n")
	return format.Source([]byte(b.String()))
}
