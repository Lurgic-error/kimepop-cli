package scaffold

import (
	"fmt"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func validateOptions(name string, f schema.Field) error {
	if f.DynamicDefault != "" && (f.DynamicDefault != schema.DynamicDefault(f.Type) || f.Array || f.Default != nil || f.Computed != nil || f.Internal || f.InputOnly || f.Parent || !f.Public() || f.Unique && f.Type != "uuid") {
		return fmt.Errorf("invalid dynamic default on %s", name)
	}
	if (len(f.Targets) > 0) != (f.Type == "polymorphicRef") {
		return fmt.Errorf("%s: targets must be provided only for polymorphicRef", name)
	}
	if f.Protected() && (f.Array || f.InputOnly || f.Internal || f.Default != nil || f.Example != nil || f.Index || f.Unique || f.Searchable || f.Lowercase || f.Pattern != "" || f.MaxLength != nil || f.MinLength != nil) {
		return fmt.Errorf("%s: protected field cannot be indexed, normalized, constrained or have a sample", name)
	}
	if f.Exact() {
		if !f.ValidPrecision() || f.Min != nil || f.Max != nil || f.Pattern != "" {
			return fmt.Errorf("%s: expected precision 1-38 and 0 <= scale < precision", name)
		}
		decimal := f
		decimal.Type = "decimal"
		decimal.Array = false
		for _, s := range []string{f.MinExact, f.MaxExact} {
			if s != "" && decimal.Validate(s) != nil {
				return fmt.Errorf("%s: invalid decimal bounds", name)
			}
		}
	} else if f.Precision != 0 || f.Scale != 0 || f.MinExact != "" || f.MaxExact != "" {
		return fmt.Errorf("%s: decimal options require an exact type", name)
	}
	if len(f.Currencies) > 0 && f.Type != "currency" && f.Type != "money" || len(f.Units) > 0 && f.Type != "quantity" {
		return fmt.Errorf("%s: incompatible currency or unit restriction", name)
	}
	for _, c := range f.Currencies {
		if (schema.Field{Type: "currency"}).Validate(c) != nil {
			return fmt.Errorf("%s: invalid currency", name)
		}
	}
	for _, u := range f.Units {
		if strings.TrimSpace(u) == "" || len(u) > 32 {
			return fmt.Errorf("%s: invalid unit", name)
		}
	}
	if !f.Array && (f.MinItems != nil || f.MaxItems != nil || f.UniqueItems) || f.MinItems != nil && *f.MinItems < 0 || f.MaxItems != nil && (*f.MaxItems < 0 || f.MinItems != nil && *f.MinItems > *f.MaxItems) {
		return fmt.Errorf("%s: invalid array constraints", name)
	}
	if (f.Type == "object") != (len(f.Properties) > 0) {
		return fmt.Errorf("%s: object requires properties", name)
	}
	for k, p := range f.Properties {
		if p.DynamicDefault != "" || p.Validator != "" || p.ManagedFile() || p.Type == "polymorphicRef" || p.Protected() || p.Computed != nil || p.Numbering != nil || p.Internal || p.InputOnly || p.Unique || p.Index || p.Type == "ref" || len(p.VisibleWhen)+len(p.RequiredWhen)+len(p.MutableWhen) > 0 {
			return fmt.Errorf("unsupported nested property %s.%s", name, k)
		}
		if err := fieldCheck(k, "", p); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	return nil
}

func validateRules(m schema.Module) error {
	for name, v := range m.Validators {
		if !ident.MatchString(name) || !v.ValidDefinition(m.Fields) {
			return fmt.Errorf("invalid validator %s", name)
		}
	}
	for k, f := range m.Fields {
		if f.Validator != "" {
			if _, ok := m.Validators[f.Validator]; !ok || f.Array || !f.Public() || f.Type != "string" && f.Type != "text" && f.Type != "phone" {
				return fmt.Errorf("invalid validator on %s", k)
			}
		}
		if f.ManagedFile() && (!m.Files || f.Required || f.Immutable || f.Default != nil) {
			return fmt.Errorf("%s requires files and must be optional and editable", k)
		}
		if (f.ManagedFile() || f.Type == "polymorphicRef") && (f.Array || f.InputOnly || f.Internal) {
			return fmt.Errorf("%s requires a single stored field", k)
		}
		for _, clause := range []map[string]any{f.RequiredWhen, f.VisibleWhen, f.MutableWhen} {
			for other, value := range clause {
				dep, ok := m.Fields[other]
				if !ok || k == other || !dep.Public() || dep.Array || dep.Structured() || dep.Validate(value) != nil || value == nil || f.InputOnly {
					return fmt.Errorf("%s: invalid condition on %s", k, other)
				}
			}
		}
	}
	for _, rule := range m.Rules {
		if len(rule.Fields) < 1 || len(rule.Fields) < 2 && rule.Kind != "nonOverlapping" {
			return fmt.Errorf("%s requires at least two fields", rule.Kind)
		}
		for i, key := range rule.Fields {
			f, ok := m.Fields[key]
			if !ok || f.InputOnly || slices.Contains(rule.Fields[:i], key) {
				return fmt.Errorf("%s: invalid rule field %s", rule.Kind, key)
			}
			switch rule.Kind {
			case "nonOverlapping":
				if !f.Required || f.Array || !f.Public() || i == 0 && f.Type != "dateRange" || i != 0 && f.Type != "string" && f.Type != "enum" && f.Type != "ref" {
					return fmt.Errorf("nonOverlapping requires a dateRange and scalar scope fields")
				}
			case "before":
				if len(rule.Fields) != 2 || f.Type != "dateOnly" || f.Array {
					return fmt.Errorf("before requires two dateOnly fields")
				}
			case "atLeastOne", "atMostOne", "exactlyOne":
			default:
				return fmt.Errorf("unknown rule %s", rule.Kind)
			}
		}
	}
	return nil
}
