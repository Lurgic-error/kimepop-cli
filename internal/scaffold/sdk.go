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
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
)

// Preserve arbitrary operation IDs through Call even where an identifier
// cannot become a unique exported Go method.
func (p project) clientOperations(extra []core.Operation) (map[string]core.Operation, error) {
	ops := map[string]core.Operation{}
	for _, op := range extra {
		if op.ID == "" || !routePathRE.MatchString(op.Path) || ops[op.ID].ID != "" {
			return nil, errors.New("invalid operation for SDK")
		}
		ops[op.ID] = op
	}
	data, _ := p.docs()
	var api struct {
		Paths map[string]map[string]struct {
			ID string `json:"operationId"`
		}
	}
	if err := json.Unmarshal(data, &api); err != nil {
		return nil, err
	}
	for path, methods := range api.Paths {
		for method, op := range methods {
			if op.ID == "" {
				continue
			}
			if ops[op.ID].ID != "" {
				return nil, fmt.Errorf("duplicate operation %s", op.ID)
			}
			ops[op.ID] = core.Operation{ID: op.ID, Path: path, Method: strings.ToUpper(method)}
		}
	}
	return ops, nil
}
func (p project) clientSource(extra []core.Operation) ([]byte, error) {
	ops, err := p.clientOperations(extra)
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	out.WriteString(banner)
	out.Write(asset(projectAssets + "sdk.go.tmpl"))
	out.WriteString("\nvar routes=map[string]route{\n")
	keys := slices.Sorted(maps.Keys(ops))
	for _, id := range keys {
		fmt.Fprintf(&out, "%q:{%q,%q},\n", id, ops[id].Method, ops[id].Path)
	}
	out.WriteString("}\n")
	used := map[string]bool{}
	for _, id := range keys {
		if !nameRE.MatchString(id) {
			continue
		}
		name := "Call" + strings.ToUpper(id[:1]) + id[1:]
		if used[name] {
			continue
		}
		used[name] = true
		fmt.Fprintf(&out, "func(c Client)%s(ctx context.Context,in Request)(*http.Response,error){return c.Call(ctx,%q,in)}\n", name, id)
	}
	return format.Source(out.Bytes())
}

func (p project) generateSDK(o options, out io.Writer) error {
	if err := p.resolve(); err != nil {
		return err
	}
	var extra []core.Operation
	if _, err := os.Lstat(filepath.Join(p.root, "service.json")); err == nil {
		if err = loadJSON(filepath.Join(p.root, "operations.json"), &extra); err != nil {
			return err
		}
	}
	src, err := p.clientSource(extra)
	if err != nil {
		return err
	}
	const dest = "sdk/client_gen.go"
	if b, err := os.ReadFile(filepath.Join(p.root, dest)); err == nil && !bytes.HasPrefix(b, []byte(banner)) {
		return errors.New("SDK destination contains authored code")
	}
	ops, err := p.clientOperations(extra)
	if err != nil {
		return err
	}
	files := p.portable(ops)
	files[dest] = fileData(src)
	return p.writeClients(files, o, out)
}
