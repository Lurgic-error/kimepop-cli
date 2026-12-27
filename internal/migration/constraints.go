package migration

import (
	"encoding/json"
	"io/fs"
	"os"
	"slices"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Reviewable scalars support bounds, preset text validators and creation defaults.
// Keep a second fingerprint so type, visibility and storage changes still fail closed.
func guided(f schema.Field) bool {
	return slices.Contains([]string{"string", "text", "integer", "number", "boolean", "enum"}, f.Type) && reviewable(f)
}

// These fields support validation of existing values during a reviewed
// revision. This does not authorize bulk replacement or transformation.
func reviewedDefaults(f schema.Field) bool {
	return reviewable(f) && (f.Exact() || slices.Contains([]string{
		"country", "currency", "bigInteger", "duration", "timeOnly", "dateOnly", "timestamp",
		"uuid", "ulid", "phone", "url", "date",
	}, f.Type))
}
func reviewable(f schema.Field) bool {
	return !f.Array && !f.Internal && !f.InputOnly && !f.Immutable && !f.Parent && f.Classification == "" && f.Mask == "" && f.ReadPermission == "" && f.WritePermission == "" && f.Validator == "" && f.Computed == nil && f.Numbering == nil && len(f.VisibleWhen)+len(f.RequiredWhen)+len(f.MutableWhen) == 0
}
func baseSignatures(mods []app.Module) (map[string]string, error) {
	copies := slices.Clone(mods)
	for i, m := range mods {
		fields := map[string]schema.Field{}
		for name, f := range m.Fields {
			switch {
			case formulaOutput(f):
				// Keep a distinct computed marker. Precision, scale and every
				// access/storage option still participate in the fingerprint.
				f.Computed = &schema.Formula{}
			case guided(f):
				f.Min, f.Max, f.MinLength, f.MaxLength, f.Default = nil, nil, nil, nil, nil
			case reviewedDefaults(f):
				f.Default, f.DynamicDefault, f.MinExact, f.MaxExact = nil, "", "", ""
			default:
				continue
			}
			fields[name] = f
		}
		copies[i].Fields = fields
	}
	return store.FieldSignatures(copies)
}

// Existing manifests include the text pattern in the compatibility base.
// Compare candidates from the field editor's finite preset list so old
// manifests remain valid and no other declaration changes slip through.
// checkRecord validates every stored value at preflight and again on apply.
func approvedPatternChange(m app.Module, name, previousBase string) bool {
	f := m.Fields[name]
	if previousBase == "" || (f.Type != "string" && f.Type != "text") || !guided(f) {
		return false
	}
	presets := []string{"", "^[A-Z0-9_-]+$", "^[a-z0-9_-]+$", "^[0-9]+$", "^[A-Za-z]+$", "^[A-Za-z0-9]+$"}
	if !slices.Contains(presets, f.Pattern) {
		return false
	}
	for _, pattern := range presets {
		f.Pattern = pattern
		m.Fields = map[string]schema.Field{name: f}
		bases, err := baseSignatures([]app.Module{m})
		if err == nil && bases[m.Key+"."+name] == previousBase {
			return true
		}
	}
	return false
}

// Pre-fingerprint revisions can be proved by an exact archived spec.
// A backup is never executed, and must match the recorded field digest.
func oldBase(root *os.Root, m app.Module, name, prior string) string {
	for _, pattern := range []string{"migrations/previous/*.spec.json", ".kimepop/.gui-backups/*/internal/modules/*/*.spec.json"} {
		files, _ := fs.Glob(root.FS(), pattern)
		for _, file := range files {
			var spec struct{ Fields map[string]json.RawMessage }
			data, err := root.ReadFile(file)
			if err != nil || json.Unmarshal(data, &spec) != nil {
				continue
			}
			var f schema.Field
			if json.Unmarshal(spec.Fields[name], &f) != nil {
				var typ string
				if json.Unmarshal(spec.Fields[name], &typ) != nil {
					continue
				}
				f = schema.Field{Type: strings.TrimSuffix(typ, "!"), Required: strings.HasSuffix(typ, "!")}
			}
			m.Fields = map[string]schema.Field{name: f}
			key := m.Key + "." + name
			sig, _ := store.FieldSignatures([]app.Module{m})
			if sig[key] == prior {
				base, _ := baseSignatures([]app.Module{m})
				return base[key]
			}
		}
	}
	return ""
}
