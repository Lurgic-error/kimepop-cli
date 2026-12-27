package scaffold

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

var optionKey = regexp.MustCompile("^[A-Za-z][A-Za-z0-9_]{0,62}$")

func validReferenceStatuses(value any) bool {
	values, ok := value.([]any)
	if !ok || len(values) == 0 {
		return false
	}
	seen := make(map[string]bool, len(values))
	size := len(values) - 1
	for _, value := range values {
		status, ok := value.(string)
		if !ok || !optionKey.MatchString(status) || seen[status] {
			return false
		}
		size += len(status)
		seen[status] = true
	}
	return size <= 1024
}

// Restrict the JSON flag to the builder's field-local rules. In particular it
// cannot set permissions, redefine types, or override generated parent links.
func applyFieldOptions(fields map[string]schema.Field, raw string) error {
	var options map[string]map[string]any
	if len(raw) > 32768 || json.Unmarshal([]byte(raw), &options) != nil || options == nil {
		return errors.New("invalid field options JSON")
	}
	for path, rules := range options {
		parts := strings.Split(path, ".")
		scope := fields
		for _, part := range parts[:len(parts)-1] {
			scope = scope[part].Properties
		}
		name := parts[len(parts)-1]
		f, ok := scope[name]
		if !ok || rules == nil {
			return fmt.Errorf("unknown field or invalid settings for %s", path)
		}
		text := f.Type == "string" || f.Type == "text"
		numeric := f.Type == "integer" || f.Type == "number"
		scalar := text || numeric || slices.Contains([]string{"boolean", "enum", "email", "date", "ref", "uuid", "phone", "url"}, f.Type)
		top := len(parts) == 1
		for k, v := range rules {
			allowed := false
			switch k {
			case "requiredWhen", "visibleWhen", "mutableWhen":
				clause, ok := v.(map[string]any)
				allowed = top && ok && len(clause) > 0 && len(clause) <= 4 && !f.Array && !f.Internal &&
					!f.InputOnly && !f.Parent && !f.Immutable && !f.Protected() && f.Computed == nil &&
					slices.Contains([]string{"string", "text", "email", "phone", "number", "integer", "decimal", "percentage", "boolean", "enum"}, f.Type)
			case "pattern":
				pattern, _ := v.(string)
				allowed = text && slices.Contains([]string{"^[A-Z0-9_-]+$", "^[a-z0-9_-]+$", "^[0-9]+$", "^[A-Za-z]+$", "^[A-Za-z0-9]+$"}, pattern)
			case "onDelete", "onArchive":
				allowed = top && f.Type == "ref" && (v == "restrict" || v == "allow")
			case "authorizeLink":
				allowed = top && v == true && f.Checked() && !f.Array && f.Required &&
					rules["updatable"] == false && rules["onArchive"] == "restrict" &&
					rules["onDelete"] != "allow" && rules["unique"] == nil &&
					rules["hierarchyDepth"] == nil && rules["within"] == nil && rules["status"] == nil
			case "status":
				allowed = top && f.Checked() && validReferenceStatuses(v)
			case "within":
				partner, ok := v.(string)
				allowed = top && f.Checked() && ok && optionKey.MatchString(partner) && partner != name &&
					fields[partner].Checked() && !fields[partner].Array
			case "hierarchyDepth":
				// The module resolver checks the target and deletion policy
				// after every option has been applied. Zero keeps ordinary refs.
				allowed = top && f.Type == "ref" && validOptionNumber(v, "integer") && v.(float64) >= 0 && v.(float64) <= 64
			case "scope":
				field, ok := v.(string)
				allowed = top && f.Type == "sequence" && f.Numbering != nil && ok && field != ""
				if allowed {
					f.Numbering.Scope = field
					delete(rules, k)
				}
			case "format", "start", "width", "fiscalMonth":
				if top && f.Type == "sequence" && f.Numbering != nil {
					n := f.Numbering
					if k == "format" && validOptionText(v) {
						n.Format = v.(string)
						allowed = !strings.ContainsAny(n.Format, "\r\n")
					}
					if k != "format" && validOptionNumber(v, "integer") && v.(float64) > 0 {
						num := int64(v.(float64))
						switch k {
						case "start":
							n.Start = num
							allowed = true
						case "width":
							n.Width = int(num)
							allowed = num <= 18
						case "fiscalMonth":
							n.FiscalMonth = int(num)
							allowed = num <= 12
						}
					}
					delete(rules, k)
				}
			case "description":
				allowed = validOptionText(v)
			case "index", "unique":
				allowed = top && scalar && !f.Array && v == true
			case "updatable":
				allowed = top && scalar && v == false
			case "minLength", "maxLength":
				n, ok := v.(float64)
				allowed = ok && text && n >= 0 && n <= 65535 && (n > 0 || k == "minLength")
			case "minExact", "maxExact":
				s, ok := v.(string)
				kind := "decimal"
				if f.Type == "percentage" {
					kind = f.Type
				}
				bound := schema.Field{Type: kind, Precision: f.Precision, Scale: f.Scale}
				allowed = ok && f.Exact() && s != "" && bound.Validate(s) == nil
			case "min", "max":
				allowed = numeric && validOptionNumber(v, f.Type)
			case "dynamicDefault":
				kind, ok := v.(string)
				allowed = top && !f.Array && ok && kind != "" && kind == schema.DynamicDefault(f.Type) && (rules["unique"] != true || kind == "uuid")
			case "default":
				s, _ := v.(string)
				_, b := v.(bool)
				advanced := slices.Contains([]string{"decimal", "percentage", "money", "quantity", "country", "currency", "timeOnly", "dateOnly", "timestamp", "duration", "phone", "uuid", "ulid", "bigInteger", "url"}, f.Type)
				allowed = top && !f.Array && rules["unique"] != true && rules["dynamicDefault"] == nil && (advanced && validDefaultValue(v) && f.Validate(v) == nil || numeric && validOptionNumber(v, f.Type) || f.Type == "boolean" && b || f.Type == "enum" && slices.Contains(f.Values, s) || text && validOptionText(v) && strings.TrimSpace(s) == s)
			}
			if !allowed {
				return fmt.Errorf("invalid %s option on %s", k, path)
			}
		}
		data, _ := json.Marshal(rules)
		if err := json.Unmarshal(data, &f); err != nil {
			return fmt.Errorf("invalid settings for %s", path)
		}
		if f.HierarchyDepth > 0 && (f.Within != "" || len(f.Status) > 0) {
			return fmt.Errorf("hierarchy depth cannot be combined with status or within on %s", path)
		}
		if rules["authorizeLink"] == true {
			// Use the same native representation as --junction.
			f.Immutable, f.Updatable, f.OnDelete = true, nil, "restrict"
		}
		if f.Exact() {
			if err := validateOptions(name, f); err != nil {
				return err
			}
			if f.Default != nil && f.Validate(f.Default) != nil {
				return fmt.Errorf("invalid exact default on %s", path)
			}
		}
		scope[name] = f
	}
	// Validate related fields after every option was applied. An otherwise
	// valid boolean or enum may itself have become conditionally visible.
	for name, settings := range options {
		if settings["requiredWhen"] == nil && settings["visibleWhen"] == nil && settings["mutableWhen"] == nil {
			continue
		}
		f := fields[name]
		if len(f.RequiredWhen) != 0 && f.Required || len(f.MutableWhen) != 0 && f.Locked() ||
			len(f.VisibleWhen) != 0 && (f.Required || f.Index || f.Unique || f.Default != nil ||
				f.DynamicDefault != "" || f.Searchable || f.Filterable != nil && *f.Filterable || f.InList != nil && !*f.InList) {
			return fmt.Errorf("incompatible conditional settings on %s", name)
		}
		for _, clause := range []map[string]any{f.RequiredWhen, f.VisibleWhen, f.MutableWhen} {
			for key, expected := range clause {
				dep := fields[key]
				value, text := expected.(string)
				_, flag := expected.(bool)
				if key == name || !optionKey.MatchString(key) || !dep.Public() || dep.Array || dep.Parent || dep.Immutable || dep.Computed != nil ||
					!(dep.Type == "boolean" && flag || dep.Type == "enum" && text && optionKey.MatchString(value) && slices.Contains(dep.Values, value)) {
					return fmt.Errorf("use a matching public boolean or enum condition on %s", name)
				}
			}
		}
	}
	// Resolve a scope only once all --field-options entries are applied.
	for _, f := range fields {
		if n := f.Numbering; n != nil {
			if strings.Contains(n.Format, "{scope}") != (n.Scope != "") {
				return errors.New("choose a scope field and include {scope} in the format")
			}
			if n.Scope == "" {
				continue
			}
			target, exists := fields[n.Scope]
			if !exists || !target.Public() || target.Parent || target.Computed != nil || target.Classification != "" ||
				target.WritePermission != "" || target.ReadPermission != "" || target.Mask != "" || !target.Required || target.Array ||
				!target.Immutable && (target.Updatable == nil || *target.Updatable) || target.Type != "string" && target.Type != "enum" {
				return errors.New("numbering scope requires a public, required, create-only string or enum")
			}
			if target.MinLength != nil && *target.MinLength > 64 {
				return errors.New("numbering scope codes allow at most 64 characters")
			}
			if target.Default != nil {
				if _, err := n.Pattern(time.Time{}, map[string]any{n.Scope: target.Default}); err != nil {
					return err
				}
			}
			if target.Type == "enum" {
				if len(target.Values) == 0 {
					return errors.New("missing numbering scope values")
				}
				for _, code := range target.Values {
					if _, err := n.Pattern(time.Time{}, map[string]any{n.Scope: code}); err != nil {
						return err
					}
				}
			}
			target.Immutable = true
			fields[n.Scope] = target
		}
	}
	return nil
}
func validDefaultValue(v any) bool {
	valid := func(item any) bool {
		return validOptionText(item) && strings.TrimSpace(item.(string)) == item.(string) && !strings.ContainsAny(item.(string), "\r\n")
	}
	if pair, ok := v.(map[string]any); ok {
		return len(pair) == 2 && (valid(pair["value"]) && valid(pair["unit"]) || valid(pair["amount"]) && valid(pair["currency"]))
	}
	return valid(v)
}

func validOptionNumber(v any, kind string) bool {
	n, ok := v.(float64)
	return ok && math.Abs(n) <= 9007199254740991 && (kind != "integer" || n == math.Trunc(n))
}
func validOptionText(v any) bool {
	s, ok := v.(string)
	return ok && strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= 512 && !strings.Contains(s, "*/") && !strings.ContainsRune(s, 0)
}
