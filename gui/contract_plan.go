package gui

import (
	"encoding/json"
	"errors"
	"path"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/scaffold"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type bindingModule struct {
	Transitions   map[string][]string
	RecordScope   string
	Release       *schema.FileRelease
	statuses      []string
	CustomActions map[string]json.RawMessage
	Actions       []string
	Permissions   map[string]string
	BasePath      string
	entity        string
	Computed      map[string]json.RawMessage
	fields        map[string]schema.Field
	hasStatuses   bool
}

func (m bindingModule) enabled(op string) bool {
	if key, custom := strings.CutPrefix(op, "action:"); custom {
		return m.CustomActions[key] != nil
	}
	return (m.Actions == nil || slices.Contains(m.Actions, op)) && (op != "changeStatus" || m.hasStatuses)
}

func usable(f schema.Field, typ string) bool {
	return f.Type == typ && f.Public() && !f.Array && !f.Parent && f.ReadPermission == "" && f.WritePermission == "" && f.Mask == ""
}
func required(f schema.Field) bool {
	return f.Required && f.Default == nil && f.DynamicDefault == "" && f.Type != "sequence"
}

func (d design) hasDelegation() bool {
	for _, m := range d.Modules {
		var v struct{ Release *schema.FileRelease }
		if len(m.Behavior) > 0 && (json.Unmarshal(m.Behavior, &v) != nil || v.Release != nil && v.Release.Delegation != nil) {
			return true
		}
	}
	return false
}

// validateDeliveries checks the submitted module declarations independently of
// the diagram's identities. The contract parser also enforces supported names,
// protocols, transforms and scope on both generated owners.
func (d design) validateDeliveries(doc architectureDocument) error {
	if len(doc.Integrations) == 0 && !d.hasDelegation() {
		return nil
	}
	invalid := errors.New("invalid service delivery binding")
	raw, err := json.Marshal(doc.Integrations)
	var links []integration.Link
	if err != nil || json.Unmarshal(raw, &links) != nil {
		return invalid
	}
	modules := make(map[string]bindingModule)
	retired := make(map[string]bool)
	for _, s := range doc.Services {
		retired[s.Name] = s.Archived
	}
	for _, r := range doc.Resources {
		retired[r.Service+"/"+r.Name] = r.Archived
	}
	for _, m := range d.Modules {
		service := m.Service
		if service == "" {
			service = d.Name
		}
		var def bindingModule
		if len(m.Behavior) > 0 && json.Unmarshal(m.Behavior, &def) != nil {
			return invalid
		}
		def.hasStatuses = m.Statuses != ""
		def.statuses = strings.Split(m.Statuses, ",")
		entity, _, route, ok := m.Plural.resolve(m.Name, m.Singular)
		if !ok {
			return invalid
		}
		def.entity = entity
		if def.BasePath == "" {
			def.BasePath = route
		}
		def.fields, err = (scaffold.BatchModule{Fields: m.Fields, FieldOptions: string(m.Options)}).DeclaredFields()
		if err != nil {
			return invalid
		}
		modules[service+"/"+m.Name] = def
	}
	runtime := func(name string) string {
		for _, service := range d.ServiceProfiles {
			if service.Name == name {
				return service.Runtime
			}
		}
		return d.Runtime
	}
	for id, m := range modules {
		if m.Release == nil || m.Release.Delegation == nil {
			continue
		}
		g := m.Release.Delegation
		source, _, _ := strings.Cut(id, "/")
		ref := g.Provider + "/" + g.Module
		contract, ok := modules[ref]
		if !ok || source == g.Provider || retired[g.Provider] || retired[ref] || runtime(source) != "go" || runtime(g.Provider) != "go" || contract.BasePath != g.Collection || contract.RecordScope != "" && contract.RecordScope != "register" || !contract.enabled("find") || contract.statuses[0] != "active" || !slices.Contains(contract.statuses, "revoked") {
			return invalid
		}
		for _, k := range []string{"delegate", "resource", "operation", "purpose", "tenant", "validFrom", "validUntil"} {
			f := contract.fields[k]
			if !usable(f, "string") || !required(f) {
				return invalid
			}
		}
	}
	for _, l := range links {
		if strings.HasPrefix(l.Trigger, "action:") && (runtime(l.Source) != "go" || runtime(l.Target) != "go") {
			return errors.New("command triggers require two Go services")
		}
		from, to := l.Source+"/"+l.SourceModule, l.Target+"/"+l.TargetModule
		src, ok := modules[from]
		target, found := modules[to]
		if !ok || !found {
			return invalid
		}
		parentKey := ""
		for key := path.Dir(l.TargetModule); key != "."; key = path.Dir(key) {
			if key == "/" || key == ".." || key == "" {
				return invalid
			}
			owner, found := modules[l.Target+"/"+key]
			if !found || retired[l.Target+"/"+key] || owner.RecordScope == "assigned" {
				return invalid
			}
			target.BasePath = owner.BasePath + "/" + target.BasePath
			if parentKey == "" {
				parentKey = owner.entity
			}
		}
		if edge := l.Transition; edge != nil && (l.Trigger != "changeStatus" || len(edge) != 2 ||
			!slices.Contains(src.statuses, edge[0]) || !slices.Contains(src.statuses, edge[1]) ||
			!slices.Contains(src.Transitions[edge[0]], edge[1])) {
			return invalid
		}
		if l.Enabled {
			permit := target.Permissions["create"]
			if permit == "" {
				permit = target.entity + ":create"
			}
			if target.RecordScope == "assigned" || retired[l.Source] || retired[l.Target] || retired[from] || retired[to] || !src.enabled(l.Trigger) || !target.enabled("create") || l.Permission != permit || !strings.HasSuffix(l.Path, "/"+target.BasePath) {
				return invalid
			}
		}
		mapped := make(map[string]bool)
		for _, mapping := range l.Mappings {
			if parentKey != "" && mapping.To == parentKey {
				if !usable(src.fields[mapping.From], "string") || mapping.Type != "string" || !mapping.Required || mapping.Transform != "copy" || mapped[parentKey] {
					return invalid
				}
				mapped[parentKey] = true
				continue
			}
			f := target.fields[mapping.To]
			if !usable(src.fields[mapping.From], mapping.Type) || !usable(f, mapping.Type) || target.Computed[mapping.To] != nil || required(f) && !mapping.Required {
				return invalid
			}
			mapped[mapping.To] = true
		}
		if parentKey != "" && !mapped[parentKey] {
			return invalid
		}
		if l.Enabled {
			for key, f := range target.fields {
				if required(f) && !mapped[key] {
					return invalid
				}
			}
		}
	}
	return nil
}
