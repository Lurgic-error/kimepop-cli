package scaffold

import (
	"fmt"
	"io"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func (p project) resolveFields(key string, fields map[string]schema.Field, id string) error {
	for _, k := range slices.Sorted(maps.Keys(fields)) {
		f := fields[k]
		for i, target := range f.Targets {
			mod, ok := p.modules[target]
			if !ok || mod.IAM || slices.Contains(f.Targets[:i], target) || !slices.Contains(mod.Actions, "find") {
				return fmt.Errorf("invalid polymorphic reference target %s", target)
			}
		}
		if f.Type != "ref" {
			continue
		}
		target, ok := p.modules[f.To]
		if !ok {
			return fmt.Errorf("%s.%s: unknown module %q", key, k, f.To)
		}
		if f.AuthorizeLink && (target.IAM || !slices.Contains(target.Actions, "find")) {
			return fmt.Errorf("link %s requires find on target", k)
		}
		for _, v := range f.Status {
			if !slices.Contains(target.Statuses, v) {
				return fmt.Errorf("%s.%s: unknown target status %s", key, k, v)
			}
		}
		if f.Within != "" {
			partner, other := fields[f.Within], target.Fields[f.Within]
			if f.Within == k || !partner.Checked() || partner.Array || other.Type != "ref" || other.To != partner.To {
				return fmt.Errorf("%s.%s: invalid within field %s", key, k, f.Within)
			}
		}
		for local, source := range f.Copy {
			src, ok := target.Fields[source]
			if !ok || !src.Public() || src.ManagedFile() || src.Type == "polymorphicRef" {
				return fmt.Errorf("%s.%s: invalid copy source %s", key, k, source)
			}
			if _, ok := fields[local]; ok {
				return fmt.Errorf("%s: duplicate copy field %s", key, local)
			}
			if src.Type == "ref" {
				src.Type = "string"
			}
			copyField := schema.Field{Type: src.Type, Precision: src.Precision, Scale: src.Scale, Properties: src.Properties, Units: src.Units, Currencies: src.Currencies, Internal: true, Array: src.Array, Values: src.Values, Ref: src.Ref}
			if err := fieldCheck(local, id, copyField); err != nil {
				return err
			}
			// Only the linker can populate a derived copy. Keep its
			// normalized update flag consistent with its internal visibility.
			copyField.Updatable = new(false)
			fields[local] = copyField
		}
	}
	return nil
}

func (p project) resolveLinks() error {
	for _, m := range p.modules {
		if m.UsesCommandReceipts() && p.Database != "sqlite" && p.Database != "postgres" && p.Database != "mysql" && p.Database != "mongodb" {
			return fmt.Errorf("%s: command replay requires PostgreSQL, SQLite, MySQL or MongoDB", m.Key)
		}
		if m.RecordScope == "register" {
			if m.IAM || m.Enterprise || m.WorkflowPolicy != nil || m.Release != nil || m.AuditTrail || m.Files || strings.Contains(m.Key, "/") ||
				!slices.Contains(m.Actions, "find") || !slices.Contains(m.Actions, "create") {
				return fmt.Errorf("%s: a shared register needs a top-level business module with create and find", m.Key)
			}
			for _, a := range m.Actions {
				if !slices.Contains([]string{"find", "list", "create"}, a) {
					return fmt.Errorf("%s: shared registers allow only create, find, list and record commands", m.Key)
				}
			}
			for _, a := range m.CustomActions {
				if a.Target != "record" || a.Method != "PATCH" || a.Async || a.Builtin != "" {
					return fmt.Errorf("%s: use an immediate record command for register changes", m.Key)
				}
			}
		} else if m.RecordScope == "assigned" {
			if m.IAM || m.Enterprise || m.WorkflowPolicy == nil || !m.AuditTrail || strings.Contains(m.Key, "/") {
				return fmt.Errorf("%s: assignment needs an audited top-level business workflow", m.Key)
			}
			for _, a := range m.CustomActions {
				if a.Target != "" && a.Target != "record" {
					return fmt.Errorf("%s: assignment requires record commands", m.Key)
				}
			}
		} else if m.RecordScope != "" {
			if m.RecordScope != "creator" || m.IAM || m.Enterprise || m.Release != nil || m.WorkflowPolicy != nil || len(m.CustomActions) > 0 || m.AuditTrail || strings.Contains(m.Key, "/") {
				return fmt.Errorf("%s: creator scope requires a standalone business record without shared workflow, history or custom actions", m.Key)
			}
		}
		for name, f := range m.Fields {
			if f.Type == "ref" && p.modules[f.To].RecordScope != "" {
				if !f.Checked() || f.OnDelete == "cascade" || f.OnDelete == "unlink" {
					return fmt.Errorf("%s: scoped references require restricted links", name)
				}
				f.AuthorizeLink = true
				m.Fields[name] = f
			}
		}
		if err := p.resolveFields(m.Key, m.Fields, m.ID); err != nil {
			return err
		}
		for name, rel := range m.Relations {
			target, ok := p.modules[rel.Module]
			link, destination := target.Fields[rel.Via], m.Key
			if rel.Forward {
				link, destination = m.Fields[rel.Via], target.Key
				if m.Storage != "relational" || target.Storage != "relational" || rel.Effective != "" || rel.Limit > 1 || link.InList != nil && !*link.InList {
					return fmt.Errorf("invalid forward relation %s", name)
				}
			}
			if !ident.MatchString(name) || !ok || m.IAM || target.IAM || !link.Checked() || !link.Public() || link.Array || link.To != destination || len(rel.Fields) == 0 || rel.Limit < 0 || rel.Limit > 100 || !slices.Contains(target.Actions, "find") || !slices.Contains(target.Actions, "list") {
				return fmt.Errorf("invalid relation %s", name)
			}
			for _, key := range []string{"relations", "expand", "asOf"} {
				if _, ok := m.Fields[key]; ok {
					return fmt.Errorf("reserved relation field %s", key)
				}
			}
			if f := target.Fields[rel.Effective]; rel.Effective != "" && (f.Type != "dateRange" || f.Array || !f.Public()) {
				return fmt.Errorf("invalid relation period %s", name)
			}
			for i, k := range rel.Fields {
				f, ok := target.Fields[k]
				if !ok || !f.Public() || f.InList != nil && !*f.InList || slices.Contains(rel.Fields[:i], k) {
					return fmt.Errorf("invalid relation field %s", k)
				}
			}
		}
		if refs := m.FormulaReferences(); len(refs) > 0 {
			for key := range refs {
				target := p.modules[m.Fields[key].To]
				if target.IAM || !slices.Contains(target.Actions, "find") {
					return fmt.Errorf("formula requires readable target %s", key)
				}
			}
			order, err := m.DerivedOrder()
			if err != nil {
				return err
			}
			m.Calculations = order
			p.modules[m.Key] = m
		}
		for k, a := range m.CustomActions {
			if err := p.resolveFields(m.Key+"."+k, a.Input, m.ID); err != nil {
				return err
			}
			for _, dep := range a.Uses {
				if _, ok := p.modules[dep]; !ok {
					return fmt.Errorf("%s: unknown dependency %s", k, dep)
				}
			}
		}
	}
	return nil
}

func checkIndexes(m schema.Module) error {
	names := map[string]string{}
	register := func(idx schema.Index) error {
		name := idx.Options.Name
		if name == "" {
			var parts []string
			for _, k := range idx.Columns() {
				suffix := fmt.Sprint(idx.Fields[k])
				if idx.Fields[k] == schema.TextIndex {
					suffix = "text"
				}
				parts = append(parts, k+"_"+suffix)
			}
			name = strings.Join(parts, "_")
		} else if !ident.MatchString(name) {
			return fmt.Errorf("%s: invalid index name %s", m.Key, name)
		}
		idx.Options.Name = ""
		def := string(pretty(idx))
		if old, ok := names[name]; ok && old != def {
			return fmt.Errorf("%s: conflicting index definitions for %s", m.Key, name)
		}
		names[name] = def
		return nil
	}
	base := map[string]bool{m.ID: true, "isArchived": false}
	if len(m.Statuses) > 0 {
		base["status"] = false
	}
	for k, f := range m.Fields {
		if f.Unique || f.Index || f.Type == "ref" {
			base[k] = f.Unique
		}
	}
	for k, unique := range base {
		idx := schema.Index{Fields: map[string]schema.IndexDirection{k: 1}}
		idx.Options.Unique = unique
		if err := register(idx); err != nil {
			return err
		}
	}
	for _, index := range m.Indexes {
		if len(index.Fields) == 0 {
			return fmt.Errorf("%s: index requires fields", m.Key)
		}
		if err := register(index); err != nil {
			return err
		}
		if c := index.Options.Collation; c != nil && (c.Locale != "en" || c.Strength != 2) {
			return fmt.Errorf("only English case-insensitive indexes are supported")
		}
		for field, value := range index.Options.Partial {
			if m.Fields[field].Protected() {
				return fmt.Errorf("protected partial index field %s", field)
			}
			if field == "isArchived" {
				if _, ok := value.(bool); !ok {
					return fmt.Errorf("archive predicate must be boolean")
				}
				continue
			}
			if _, ok := m.Fields[field]; !ok && field != "status" {
				return fmt.Errorf("unknown partial index field %s", field)
			}
			switch v := value.(type) {
			case string:
				if !regexp.MustCompile(`^[A-Za-z0-9_. -]+$`).MatchString(v) {
					return fmt.Errorf("unsupported partial index value")
				}
			case map[string]any:
				if len(v) != 1 || v["$type"] != "string" {
					return fmt.Errorf("unsupported partial index predicate")
				}
			default:
				return fmt.Errorf("unsupported partial index value")
			}
		}
		for k, v := range index.Fields {
			f, ok := m.Fields[k]
			if (!ok && !schema.ReservedField(k, m.ID)) || f.Protected() || f.InputOnly || (v != 1 && v != -1 && v != schema.TextIndex) || (v == schema.TextIndex && (index.Options.Unique || len(index.Fields) > 1)) {
				return fmt.Errorf("%s: invalid index field %s", m.Key, k)
			}
		}
	}
	return nil
}

func (p project) referenceWarnings(out io.Writer) {
	names := map[string]string{}
	for key, m := range p.modules {
		names[m.Entity] = key
	}
	for _, key := range slices.Sorted(maps.Keys(p.modules)) {
		m := p.modules[key]
		for _, name := range slices.Sorted(maps.Keys(m.Fields)) {
			f := m.Fields[name]
			if target := names[name]; target != "" && target != key && f.Type == "string" && f.Public() {
				fmt.Fprintf(out, "WARN %s.%s matches a module. Consider ref(%s) if it stores a record ID.\n", key, name, target)
			}
			if f.Mode != "sync" {
				continue
			}
			target := p.modules[f.To]
			if !slices.Contains(target.Actions, "update") && !slices.ContainsFunc(slices.Collect(maps.Values(target.CustomActions)), func(a schema.Action) bool { return a.Target == "record" }) {
				fmt.Fprintf(out, "WARN %s.%s uses sync but %s has no update or record action.\n", key, name, f.To)
			}
		}
	}
}

// Check the creation options after combining all switches. Authored Go specs
// may use AuthorizeLink independently, so this is not a general spec rule.
func checkJunctionOptions(s schema.Spec) error {
	var keys []string
	for key, f := range s.Fields {
		if f.AuthorizeLink {
			keys = append(keys, key)
		}
	}
	if len(keys) == 0 {
		return nil
	}
	if len(keys) != 2 || s.Fields[keys[0]].To == s.Fields[keys[1]].To {
		return fmt.Errorf("a linking module needs two different targets")
	}
	matched := false
	for _, index := range s.Indexes {
		if len(index.Fields) != 2 || index.Fields[keys[0]] != 1 || index.Fields[keys[1]] != 1 {
			continue
		}
		if matched || !index.Options.Unique || index.Options.Partial != nil || index.Options.Sparse {
			return fmt.Errorf("use one unique index on the two link fields")
		}
		matched = true
	}
	if !matched {
		return fmt.Errorf("add a unique index on the two link fields")
	}
	return nil
}

func (p project) junction(s *schema.Spec, pair string) error {
	targets := split(pair)
	if len(targets) != 2 || targets[0] == targets[1] {
		return fmt.Errorf("junction requires two different modules")
	}
	if s.Fields == nil {
		s.Fields = map[string]schema.Field{}
	}
	index := schema.Index{Fields: map[string]schema.IndexDirection{}}
	index.Options.Unique = true
	for _, key := range targets {
		spec, ok := p.specs[key]
		if !ok {
			return fmt.Errorf("unknown junction target %s", key)
		}
		name, _, _ := names(spec.Name, spec.Singular, spec.Plural)
		if _, exists := s.Fields[name]; exists {
			return fmt.Errorf("junction link name %s already exists", name)
		}
		s.Fields[name] = schema.Field{Type: "ref", To: key, Required: true, Immutable: true, AuthorizeLink: true, OnDelete: "restrict", OnArchive: "restrict"}
		index.Fields[name] = 1
	}
	s.Indexes = append(s.Indexes, index)
	return nil
}
