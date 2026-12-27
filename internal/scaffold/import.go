package scaffold

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type actorDeclarations map[string]schema.Field

func (a *actorDeclarations) UnmarshalJSON(data []byte) error {
	var declarations map[string]json.RawMessage
	if err := json.Unmarshal(data, &declarations); err != nil || declarations == nil {
		return fmt.Errorf("actor must be an object")
	}
	fields := actorDeclarations{}
	for name, raw := range declarations {
		f := schema.Field{Type: "string"}
		if raw[0] == '"' {
			if err := json.Unmarshal(raw, &f.Type); err != nil {
				return err
			}
		} else {
			dec := json.NewDecoder(bytes.NewReader(raw))
			dec.DisallowUnknownFields()
			if err := dec.Decode(&f); err != nil || raw[0] != '{' {
				return declarationError(fmt.Sprintf("Actor field %q must be a string or object", name))
			}
		}
		if f.Example == nil {
			switch f.Type {
			case "date":
				f.Example = "2026-01-01T00:00:00.000Z"
			case "boolean":
				f.Example = true
			case "number":
				f.Example = 1.0
			default:
				f.Example = "Example " + name
			}
		}
		fields[name] = f
	}
	*a = fields
	return nil
}

func parseSpec(raw []byte, js bool) (schema.Spec, error) {
	return parseSpecWithTypes(raw, js, extensions{})
}

func parseSpecWithTypes(raw []byte, js bool, e extensions) (schema.Spec, error) {
	var spec schema.Spec
	if js {
		data, err := declaration(raw)
		if err != nil {
			return spec, err
		}
		raw = data
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return spec, err
	}
	normalize := func(src any) error {
		fields, _ := src.(map[string]any)
		for k, v := range fields {
			switch value := v.(type) {
			case string:
				if k == "_id" {
					return fmt.Errorf("field %q is provided by the framework", k)
				}
				if ref, ok := strings.CutPrefix(value, "extension:"); ok {
					id, alias, _ := strings.Cut(ref, "/")
					field, exists := e.manifests[id].Types[alias]
					if !exists {
						return fmt.Errorf("unknown extension type %q", ref)
					}
					fields[k] = field
					e.used[id] = true
					continue
				}
				parsed, _, err := parseFields(k + ":" + value)
				if err != nil {
					return fmt.Errorf("field %q: %w", k, err)
				}
				if len(parsed) > 1 {
					return fmt.Errorf("field %q shorthand %q declares more than one field", k, value)
				}
				if parsed[k].Type == "" {
					return fmt.Errorf("invalid field %q", k)
				}
				fields[k] = parsed[k]
			case map[string]any:
				if _, ok := value["type"]; !ok {
					value["type"] = "string"
				}
			default:
				return fmt.Errorf("invalid field %s", k)
			}
		}
		return nil
	}
	if _, ok := obj["indexes"]; ok {
		var original struct{ Indexes json.RawMessage }
		if err := json.Unmarshal(raw, &original); err != nil {
			return spec, err
		}
		obj["indexes"] = original.Indexes
	}
	if err := normalize(obj["fields"]); err != nil {
		return spec, err
	}
	actions, _ := obj["customActions"].(map[string]any)
	for _, rawAction := range actions {
		action, _ := rawAction.(map[string]any)
		if err := normalize(action["output"]); err != nil {
			return spec, err
		}
		if err := normalize(action["input"]); err != nil {
			return spec, err
		}
	}
	dec := json.NewDecoder(bytes.NewReader(pretty(obj)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&spec); err != nil {
		return spec, err
	}
	if len(spec.Display) == 0 {
		for _, k := range keysInOrder(raw) {
			if f := spec.Fields[k]; f.Required && !f.Parent && displayable(f) {
				spec.Display = []string{k}
				break
			}
		}
	}
	return spec, nil
}

func (p *project) importNode(root string, out io.Writer) error {
	dir := filepath.Join(root, "src/modules")
	if data, err := os.ReadFile(filepath.Join(root, "kimepop.config.js")); err == nil {
		raw, err := declaration(data)
		if err != nil {
			return err
		}
		var cfg struct {
			Actor actorDeclarations `json:"actor"`
		}
		if err = json.Unmarshal(raw, &cfg); err != nil {
			return err
		}
		if p.Actor == nil {
			p.Actor = map[string]schema.Field{}
		}
		for k, v := range cfg.Actor {
			if _, exists := p.Actor[k]; exists {
				return fmt.Errorf("actor field already exists: %s", k)
			}
			p.Actor[k] = v
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	err := filepath.WalkDir(dir, func(file string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(file, ".spec.js") {
			return nil
		}
		if !d.Type().IsRegular() {
			return fmt.Errorf("not a regular file %s", file)
		}
		rel, err := filepath.Rel(dir, filepath.Dir(file))
		if err != nil {
			return err
		}
		key := filepath.ToSlash(rel)
		if !moduleRE.MatchString(key) {
			return fmt.Errorf("invalid module path %s", key)
		}
		if _, exists := p.specs[key]; exists {
			return fmt.Errorf("module already exists: %s", key)
		}
		raw, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		spec, err := parseSpec(raw, true)
		if err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
		p.specs[key], p.pending[key] = spec, true
		return nil
	})
	if err != nil {
		return err
	}
	if len(p.pending) == 0 {
		return fmt.Errorf("no module specs found in %s", dir)
	}
	if p.pending["users"] && p.pending["sessions"] && p.pending["roles"] && p.specs["users"].Domain == "iam" {
		p.iam = true
		if data, err := os.ReadFile(filepath.Join(dir, "roles/seed/roles.json")); err == nil {
			p.seed = data
		}
	}
	return p.migrateDeclarations(root, out)
}

var presets = []string{"users", "roles", "sessions"}

const seedPath = "internal/modules/roles/seed/roles.json"
const defaultSeed = `[{"name":"administrator","description":"Full access to every module.","permissions":["*"],"isSystem":true}]`

func (p *project) installIAM(force bool) error {
	if p.Database == "mysql" || p.Database == "mongodb" {
		for _, name := range []string{"main.go", "internal/documentdb/budgets.go"} {
			info, err := os.Lstat(filepath.Join(p.root, name))
			if err != nil || !info.Mode().IsRegular() {
				return fmt.Errorf("document IAM needs current runtime files. Review kimepop-go upgrade before add-iam")
			}
		}
		entry, err := os.ReadFile(filepath.Join(p.root, "main.go"))
		if err != nil || bytes.Contains(entry, []byte("modules.Enterprise || seed ||")) {
			return fmt.Errorf("document IAM needs seed-iam startup support. Review kimepop-go upgrade and merge any custom startup before add-iam")
		}
	}
	for _, key := range presets {
		if _, ok := p.specs[key]; ok && !force {
			return fmt.Errorf("%s exists, use generate or add-iam --force", key)
		}
		s, err := parseSpec(asset("templates/presets/iam/"+key+".spec.js"), true)
		if err != nil {
			return err
		}
		p.specs[key], p.pending[key] = s, true
	}
	p.iam = true
	p.seed = []byte(defaultSeed)
	return nil
}

func (p project) registry() map[string]bool {
	grants := map[string]bool{}
	if p.iam {
		for _, name := range p.consumerPermissions {
			grants[name] = true
		}
		for _, name := range []string{"user:invite", "user:delegate", "user:approveGrant", "user:reviewAccess", "user:renewGrant", "user:revokeGrant", "user:emergencyAccess"} {
			grants[name] = true
		}
	}
	for _, m := range p.modules {
		for _, name := range m.WorkflowPolicy.ReviewerGrants() {
			grants[name] = true
		}
		for _, f := range m.Fields {
			for _, name := range []string{f.ReadPermission, f.WritePermission} {
				if name != "" {
					grants[name] = true
				}
			}
		}
		for _, r := range m.Routes {
			grants["*"] = true
			grants[r.Permission] = true
			grants[strings.SplitN(r.Permission, ":", 2)[0]+":*"] = true
		}
	}
	return grants
}
func (p project) iamFiles(files plan, cmd string) error {
	grants := p.registry()
	files["internal/modules/roles/permissions.json"] = file{pretty(slices.Sorted(maps.Keys(grants))), false}
	seed := p.seed
	if seed == nil {
		seed = []byte(defaultSeed)
	}
	files[seedPath] = file{seed, cmd != "add-iam"}
	if cmd == "import-node" {
		return p.checkSeed(grants)
	}
	return nil
}
func (p project) checkSeed(grants map[string]bool) error {
	seed := p.seed
	if seed == nil {
		seed = []byte(defaultSeed)
	}
	var roles []json.RawMessage
	if json.Unmarshal(seed, &roles) != nil || roles == nil {
		return fmt.Errorf("%s must be a JSON array", seedPath)
	}
	for _, raw := range roles {
		var role struct {
			Name        string
			Permissions json.RawMessage
		}
		if len(raw) == 0 || raw[0] != '{' || json.Unmarshal(raw, &role) != nil {
			return fmt.Errorf("%s contains a role entry that is not an object", seedPath)
		}
		if role.Name == "" {
			return fmt.Errorf("%s: missing role name", seedPath)
		}
		var permissions []string
		if role.Permissions != nil && (json.Unmarshal(role.Permissions, &permissions) != nil || permissions == nil) {
			return fmt.Errorf("%s: role %q has a non-array \"permissions\" field", seedPath, role.Name)
		}
		for _, g := range permissions {
			if !grants[g] && g != "*" {
				return fmt.Errorf("%s: unknown grant %s in seed role %s", seedPath, g, role.Name)
			}
		}
	}
	return nil
}

func validateIAM(m schema.Module) error {
	preset, err := parseSpec(asset("templates/presets/iam/"+m.Key+".spec.js"), true)
	if err != nil {
		return err
	}
	if m.Bulk == nil || *m.Bulk {
		return fmt.Errorf("bulk writes must be disabled for %s", m.Key)
	}
	for _, a := range m.Actions {
		if !slices.Contains(preset.Actions, a) {
			return fmt.Errorf("unsafe IAM action %s.%s", m.Key, a)
		}
	}
	for k, required := range preset.Fields {
		f, exists := m.Fields[k]
		if !exists || f.Type != required.Type || f.Array != required.Array || f.Internal != required.Internal || f.InputOnly != required.InputOnly || required.Unique && !f.Unique || required.Required && !f.Required {
			return fmt.Errorf("incompatible IAM field %s.%s", m.Key, k)
		}
	}
	if m.Key == "users" {
		f := m.Fields["password"]
		if f.Trim == nil || *f.Trim || f.Lowercase || f.MinLength == nil || *f.MinLength < 12 || !m.Fields["email"].Lowercase {
			return fmt.Errorf("unsafe password or email normalization")
		}
	}
	return nil
}
