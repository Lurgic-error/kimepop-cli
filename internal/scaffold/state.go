package scaffold

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path"
	"strings"
)

const stateFile = ".kimepop/state.json"

type projectState struct {
	Work          map[string]string `json:"work,omitempty"`
	Version       string            `json:"kimepopVersion,omitempty"`
	Authored      map[string]string `json:"authored"`
	Documentation map[string]string `json:"documentation,omitempty"`
}

// Keep the docs-only command scoped to the same four artifacts as generation.
// Legacy manifests have no claim over a pre-existing document.
func documentationPath(name string) bool {
	switch name {
	case "docs/API.md", "internal/modules/openapi.json", "docs/_generated/KIMEPOP.md", "docs/_generated/GUI.md":
		return true
	}
	return false
}

func contentHash(data []byte) string {
	return fmt.Sprintf("%x", sha256.Sum256(bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n"))))
}

func loadState(root *os.Root, cmd string) (projectState, error) {
	s := projectState{Authored: map[string]string{}}
	if cmd != "create-project" {
		raw, err := root.ReadFile(stateFile)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return s, err
		}
		if err == nil {
			if json.Unmarshal(raw, &s) != nil || s.Authored == nil || len(raw) == 0 || bytes.TrimSpace(raw)[0] != '{' {
				return s, fmt.Errorf("invalid %s, restore the tracked copy", stateFile)
			}
			for name := range s.Authored {
				if documentationPath(name) {
					return s, fmt.Errorf("conflicting documentation ownership in %s, restore the tracked copy", stateFile)
				}
			}
			for name, hash := range s.Documentation {
				h, err := hex.DecodeString(hash)
				if !documentationPath(name) || err != nil || len(h) != sha256.Size {
					return s, fmt.Errorf("invalid documentation record in %s, restore the tracked copy", stateFile)
				}
			}
		}
	}
	if cmd == "init" || cmd == "create-project" || cmd == "upgrade" {
		s.Version = version
	}
	return s, nil
}

// Parse authored Go rather than searching comments for function names.
// The compiler and generated integration tests check full type signatures.
func inspectAuthored(name string, data []byte) error {
	src, err := parser.ParseFile(token.NewFileSet(), name, data, parser.SkipObjectResolution)
	if err != nil {
		return err
	}
	if !strings.HasPrefix(name, "internal/") {
		return nil
	}
	found := map[string]bool{}
	for _, decl := range src.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Recv != nil || fn.Body == nil {
			continue
		}
		found[fn.Name.Name] = true
		if strings.HasPrefix(fn.Name.Name, "Test") && len(fn.Body.List) > 0 {
			found["test"] = true
		}
	}
	base := path.Base(name)
	required := map[string][]string{"hooks.go": {"Apply", "Validate", "Authorize"}, "events.go": {"OnEvent"}, "hooks_test.go": {"test"}, "rules.go": {"Validate", "Permit"}}[base]
	if action, yes := strings.CutPrefix(base, "action_"); yes && len(action) > 3 {
		required = []string{"action" + strings.ToUpper(action[:1]) + strings.TrimSuffix(action[1:], ".go")}
	}
	for _, fn := range required {
		if !found[fn] {
			return fmt.Errorf("%s missing %s", name, fn)
		}
	}
	return nil
}
