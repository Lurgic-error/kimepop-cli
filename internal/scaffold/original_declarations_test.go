package scaffold

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/scripts/replay"
)

func TestOriginalDeclarationAssertions(t *testing.T) {
	for _, suite := range []string{"spec", "permissionRegistry", "projectConfig"} {
		t.Run(suite, func(t *testing.T) { replay.Run(t, suite, replayDeclaration) })
	}
}

// Convert compiler results to the shape consumed by the original JS tests.
// Node still owns CommonJS serialization and filesystem fixtures.
func replayDeclaration(method string, args []any) (any, error) {
	switch method {
	case "fields":
		fields, _, err := parseFields(args[0].(string))
		if err != nil {
			return nil, err
		}
		out := object{}
		for name, f := range fields {
			var v object
			if err := json.Unmarshal(pretty(f), &v); err != nil {
				return nil, err
			}
			v["required"] = f.Required
			out[name] = v
		}
		return out, nil
	case "actor":
		var cfg config
		if err := json.Unmarshal(pretty(args[0]), &cfg.Actor); err != nil {
			return nil, err
		}
		if err := cfg.validateActor(); err != nil {
			return nil, err
		}
		out := []object{}
		for _, k := range args[1].([]any) {
			name := k.(string)
			f := cfg.Actor[name]
			out = append(out, object{"name": name, "index": f.Index, "example": f.Example, "mongooseType": strings.ToUpper(f.Type[:1]) + f.Type[1:]})
		}
		return out, nil
	case "permissions":
		each := map[string][]string{}
		all := map[string]bool{}
		for _, v := range args[0].([]any) {
			m, err := replayModule(v)
			if err != nil {
				return nil, err
			}
			grants := project{modules: map[string]schema.Module{m.Key: m}}.registry()
			for grant := range grants {
				if strings.HasSuffix(grant, "*") {
					continue
				}
				each[m.Entity] = append(each[m.Entity], grant)
				all[grant] = true
			}
			slices.Sort(each[m.Entity])
		}
		return object{"PERMISSIONS_BY_MODULE": each, "ALL_PERMISSIONS": append([]string{}, slices.Sorted(maps.Keys(all))...)}, nil
	case "spec":
		m, err := replayModule(args[0])
		if err != nil {
			return nil, err
		}
		grants := map[string]string{}
		for _, r := range m.Routes {
			key := r.Action
			if key == "lookup" || key == "find" || key == "list" {
				key = "read"
			}
			grants[key] = r.Permission
		}
		out := object{"permissions": grants, "actions": m.Actions, "managedStatuses": append([]string{}, m.ManagedStatuses...), "transitions": m.Transitions, "basePath": m.BasePath, "naming": object{"singular": strings.ToUpper(m.Entity[:1]) + m.Entity[1:]}}
		for _, set := range []string{"fields", "settableFields", "updatableFields", "persistedFields", "inputOnlyFields"} {
			out[set] = []object{}
		}
		for _, name := range slices.Sorted(maps.Keys(m.Fields)) {
			f := withExample(name, m.Fields[name])
			field := object{"name": name, "internal": f.Internal, "inputOnly": f.InputOnly, "updatable": !f.Locked(), "example": f.Example}
			if f.Parent {
				out["parentField"] = field
			}
			for key, include := range map[string]bool{"fields": true, "settableFields": !f.Internal, "updatableFields": !f.Locked(), "persistedFields": !f.InputOnly, "inputOnlyFields": f.InputOnly} {
				if include {
					out[key] = append(out[key].([]object), field)
				}
			}
		}
		return out, nil
	}
	return nil, fmt.Errorf("unexpected declaration operation %s", method)
}

func replayModule(raw any) (schema.Module, error) {
	spec, err := parseSpec(pretty(raw), false)
	if err != nil {
		return schema.Module{}, err
	}
	for name, f := range spec.Fields {
		if f.Parent {
			return compile("parent/"+spec.Name, spec, map[string]schema.Module{"parent": {Entity: name, Path: "/api/v1/parents"}})
		}
	}
	return compile(spec.Name, spec, nil)
}
