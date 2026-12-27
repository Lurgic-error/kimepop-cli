package scaffold

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/format"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/contractgen"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type serviceSpec struct {
	RegisterWorkflow bool                       `json:"registerWorkflow,omitempty"`
	RegisterStorage  bool                       `json:"registerStorage,omitempty"`
	Architecture     string                     `json:"architecture,omitempty"`
	ContractVersion  string                     `json:"contractVersion,omitempty"`
	Requires         map[string]string          `json:"requires,omitempty"`
	Name             string                     `json:"name"`
	Runtime          string                     `json:"runtime,omitempty"`
	Database         string                     `json:"database,omitempty"`
	DatabaseName     string                     `json:"databaseName,omitempty"`
	Anonymous        []string                   `json:"anonymous,omitempty"`
	Owns             []string                   `json:"owns,omitempty"`
	OpenAPI          string                     `json:"openapi,omitempty"`
	BasePath         string                     `json:"basePath,omitempty"`
	PrivateAPI       string                     `json:"privateAPI,omitempty"`
	AsyncAPI         string                     `json:"asyncapi,omitempty"`
	Modules          map[string]json.RawMessage `json:"modules,omitempty"`
	Metadata         json.RawMessage            `json:"metadata,omitempty"`
}

type routeOwner struct {
	Service string `json:"service"`
	core.Operation
}

type servicePlan struct {
	project    project
	spec       serviceSpec
	files      plan
	operations []core.Operation
}

type workspacePlan struct {
	packages map[string][]byte
	services []servicePlan
	owners   map[string]string
	routes   []routeOwner
}

var dbName = regexp.MustCompile("^[a-zA-Z][a-zA-Z0-9_-]*$")
var routePathRE = regexp.MustCompile("^(/[a-zA-Z0-9._~{}-]+)+$")

func loadWorkspace(input string) (workspacePlan, error) {
	var result workspacePlan
	var manifest struct {
		RegisterPackages bool          `json:"registerPackages,omitempty"`
		Services         []serviceSpec `json:"services"`
	}
	data, err := os.ReadFile(input)
	if err != nil {
		return result, err
	}
	if err = schema.CheckJSON(data); err != nil {
		return result, err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err = dec.Decode(&manifest); err != nil {
		return result, err
	}
	if dec.Decode(new(any)) != io.EOF || len(manifest.Services) == 0 {
		return result, fmt.Errorf("expected one workspace manifest with services")
	}
	src, err := os.OpenRoot(filepath.Dir(input))
	if err != nil {
		return result, err
	}
	defer src.Close()
	result.owners = map[string]string{}
	names, stores := map[string]bool{}, map[string]bool{}
	gateway := http.NewServeMux()
	for _, s := range manifest.Services {
		name := strings.ToLower(s.Name)
		if !pathRE.MatchString(s.Name) || names[name] {
			return result, fmt.Errorf("invalid or duplicate service %q", s.Name)
		}
		names[name] = true
		if s.Runtime == "" {
			s.Runtime = "go"
		}
		if s.Runtime != "go" && s.Runtime != "external" {
			return result, fmt.Errorf("unsupported runtime for %s", s.Name)
		}
		if s.Architecture != "" && (s.Architecture != "strict" || s.Runtime != "go") {
			return result, fmt.Errorf("invalid architecture for %s", s.Name)
		}
		if s.Runtime == "go" {
			if s.Database == "" {
				s.Database = "postgres"
			}
			if s.Database != "postgres" && s.Database != "sqlite" {
				return result, fmt.Errorf("invalid database for %s", s.Name)
			}
			if s.DatabaseName == "" {
				s.DatabaseName = name
			}
		}
		if s.DatabaseName != "" {
			key := strings.ToLower(s.DatabaseName)
			if stores[key] || !dbName.MatchString(key) {
				return result, fmt.Errorf("invalid or shared database %q", s.DatabaseName)
			}
			stores[key] = true
		}
		for _, id := range s.Owns {
			if strings.TrimSpace(id) == "" || result.owners[id] != "" {
				return result, fmt.Errorf("invalid or duplicate ownership %q", id)
			}
			result.owners[id] = s.Name
		}
		service := servicePlan{spec: s, files: plan{}, operations: []core.Operation{}}
		if err = service.storageProposal(); err != nil {
			return result, fmt.Errorf("%s: %w", s.Name, err)
		}
		if err = service.prepareModules(); err != nil {
			return result, fmt.Errorf("%s: %w", s.Name, err)
		}
		if err = service.contracts(src, gateway); err != nil {
			return result, fmt.Errorf("%s: %w", s.Name, err)
		}
		if err = service.registerFlow(); err != nil {
			return result, fmt.Errorf("%s: %w", s.Name, err)
		}
		for _, op := range service.operations {
			if !op.Private {
				result.routes = append(result.routes, routeOwner{s.Name, op})
			}
		}
		result.services = append(result.services, service)
	}
	if err := result.checkWorkflowRoutes(); err != nil {
		return result, err
	}
	if manifest.RegisterPackages {
		if err := result.registerPackages(); err != nil {
			return result, err
		}
	}
	return result, result.checkDependencies()
}

func (s *servicePlan) prepareModules() error {
	if s.spec.Runtime == "external" {
		if len(s.spec.Modules) > 0 {
			return fmt.Errorf("external component cannot generate modules")
		}
		return nil
	}
	p := project{config: config{Architecture: s.spec.Architecture, Name: s.spec.Name, Database: s.spec.Database, Enterprise: true}, pending: map[string]bool{}, modules: map[string]schema.Module{}, specs: map[string]schema.Spec{}}
	for _, key := range slices.Sorted(maps.Keys(s.spec.Modules)) {
		spec, err := parseSpec(s.spec.Modules[key], false)
		if err != nil {
			return fmt.Errorf("module %s: %w", key, err)
		}
		p.specs[key], p.pending[key] = spec, true
	}
	if err := p.resolve(); err != nil {
		return err
	}
	s.project = p
	// The editable module specs in the generated service are the source of truth.
	s.spec.Modules = nil
	return nil
}

type apiParameter struct {
	Name, In string
	Required bool
	Ref      string `json:"$ref"`
}

// Path parameters apply to all methods unless overridden on the operation.
func applyHeaders(op *core.Operation, defs map[string]apiParameter, lists ...[]apiParameter) error {
	for _, list := range lists {
		for _, p := range list {
			if p.Ref != "" {
				name, local := strings.CutPrefix(p.Ref, "#/components/parameters/")
				def, ok := defs[name]
				if !local || !ok || def.Ref != "" {
					return fmt.Errorf("unresolved parameter %q", p.Ref)
				}
				p = def
			}
			if p.In == "header" {
				switch strings.ToLower(p.Name) {
				case "if-match":
					op.IfMatch = p.Required
				case "idempotency-key":
					op.Idempotent = p.Required
				}
			}
		}
	}
	return nil
}

func (s *servicePlan) contracts(root *os.Root, gateway *http.ServeMux) error {
	pending := map[string]bool{}
	for _, id := range s.spec.Anonymous {
		if pending[id] || s.spec.Runtime != "go" {
			return fmt.Errorf("invalid anonymous operation %q", id)
		}
		pending[id] = true
	}
	ids := map[string]bool{}
	mux := http.NewServeMux()
	for _, k := range slices.Sorted(maps.Keys(s.project.modules)) {
		m := s.project.modules[k]
		for _, r := range m.Routes {
			ids[operationID(m, r)] = true
			if err := checkRoute(mux, r.Method+" "+r.Path); err != nil {
				return err
			}
		}
	}
	for _, file := range []struct {
		input, output, base string
		private             bool
	}{
		{s.spec.OpenAPI, "openapi.json", s.spec.BasePath, false},
		{s.spec.PrivateAPI, "private.json", "", true},
		{s.spec.AsyncAPI, "asyncapi.json", "", true},
	} {
		if file.input == "" {
			continue
		}
		if !fs.ValidPath(file.input) {
			return fmt.Errorf("invalid contract path %q", file.input)
		}
		info, err := root.Lstat(file.input)
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("expected regular contract file %s", file.input)
		}
		raw, err := root.ReadFile(file.input)
		if err != nil {
			return err
		}
		if err = schema.CheckJSON(raw); err != nil {
			return err
		}
		s.files[file.output] = fileData(raw)
		var doc struct {
			Paths      map[string]map[string]json.RawMessage
			Channels   map[string]json.RawMessage
			Components struct{ Parameters map[string]apiParameter }
		}
		if err = json.Unmarshal(raw, &doc); err != nil {
			return err
		}
		if file.output == "asyncapi.json" {
			if doc.Channels == nil {
				return fmt.Errorf("missing AsyncAPI channels")
			}
			continue
		}
		if s.spec.Architecture == "strict" {
			typed, err := contractgen.CompileLocal(raw)
			if err != nil {
				return fmt.Errorf("%s: %w", file.input, err)
			}
			dir := "clientapi"
			if file.private {
				dir = "privateapi"
			}
			for name, content := range typed {
				s.files[path.Join("internal/adapters", dir, name)] = fileData(content)
			}
		}
		if doc.Paths == nil {
			return fmt.Errorf("missing OpenAPI paths")
		}
		for _, route := range slices.Sorted(maps.Keys(doc.Paths)) {
			mounted := strings.TrimSuffix(file.base, "/") + route
			if !strings.HasPrefix(route, "/") || !routePathRE.MatchString(mounted) || path.Clean(mounted) != mounted {
				return fmt.Errorf("invalid contract path %q", mounted)
			}
			item := doc.Paths[route]
			var shared []apiParameter
			if raw, ok := item["parameters"]; ok {
				if err = json.Unmarshal(raw, &shared); err != nil {
					return err
				}
			}
			for _, method := range slices.Sorted(maps.Keys(item)) {
				if strings.HasPrefix(method, "x-") || slices.Contains([]string{"parameters", "description", "summary", "servers"}, method) {
					continue
				}
				if !slices.Contains([]string{"get", "post", "put", "patch", "delete", "head", "options"}, method) {
					return fmt.Errorf("unsupported path member %s", method)
				}
				var operation struct {
					ID         string `json:"operationId"`
					Permission string `json:"x-permission"`
					Security   []json.RawMessage
					Parameters []apiParameter
					Responses  map[string]json.RawMessage
				}
				if err = json.Unmarshal(item[method], &operation); err != nil {
					return err
				}
				if strings.TrimSpace(operation.ID) == "" || ids[operation.ID] || len(operation.Responses) == 0 {
					return fmt.Errorf("invalid or duplicate operation %q", operation.ID)
				}
				ids[operation.ID] = true
				if operation.Permission == "" {
					operation.Permission = s.spec.Name + ":" + operation.ID
				}
				op := core.Operation{ID: operation.ID, Method: strings.ToUpper(method), Path: mounted, Private: file.private, Permission: operation.Permission}
				if err = applyHeaders(&op, doc.Components.Parameters, shared, operation.Parameters); err != nil {
					return err
				}
				if pending[op.ID] {
					if operation.Security == nil || len(operation.Security) != 0 || !op.PublicEligible() {
						return fmt.Errorf("operation %q lacks a safe public contract", op.ID)
					}
					op.Anonymous = true
					delete(pending, op.ID)
				}
				pattern := op.Method + " " + op.Path
				if err = checkRoute(mux, pattern); err != nil {
					return err
				}
				if !op.Private {
					if err = checkRoute(gateway, pattern); err != nil {
						return err
					}
				}
				s.operations = append(s.operations, op)
			}
		}
	}
	if len(pending) > 0 {
		return fmt.Errorf("unknown anonymous operations: %v", slices.Sorted(maps.Keys(pending)))
	}
	return nil
}

func fileData(raw []byte) file { return file{data: raw} }

func (s servicePlan) write(dir string) error {
	spec := s.spec
	if spec.OpenAPI != "" {
		spec.OpenAPI = "openapi.json"
	}
	if spec.PrivateAPI != "" {
		spec.PrivateAPI = "private.json"
	}
	if spec.AsyncAPI != "" {
		spec.AsyncAPI = "asyncapi.json"
	}
	s.files["service.json"] = fileData(pretty(spec))
	s.files["operations.json"] = fileData(pretty(s.operations))
	if spec.Runtime == "external" {
		if err := os.Mkdir(dir, 0755); err != nil {
			return err
		}
		for k, f := range s.files {
			if err := os.WriteFile(filepath.Join(dir, k), f.data, 0644); err != nil {
				return err
			}
		}
		return nil
	}
	p := s.project
	p.root = dir
	files, err := p.render("create-project", "", false, false)
	if err != nil {
		return err
	}
	maps.Copy(files, s.files)
	if err = brokerManifest(files); err != nil {
		return err
	}
	if spec.Architecture == "strict" {
		domain, err := ownershipSource(spec.Owns)
		if err != nil {
			return err
		}
		files["internal/domain/ownership_gen.go"] = fileData(domain)
	}
	client, err := p.clientSource(s.operations)
	if err != nil {
		return err
	}
	files["sdk/client_gen.go"] = fileData(client)
	anchor := []byte("core.Handler(db, modules.All, auth, modules.OpenAPI)")
	main := files["main.go"]
	if bytes.Count(main.data, anchor) != 1 {
		return fmt.Errorf("missing HTTP composition root")
	}
	main.data = bytes.Replace(main.data, anchor, []byte("contractRouter(db, auth, "+string(anchor)+")"), 1)
	files["main.go"] = main
	for _, name := range []string{"contract_gen.go", "contract_handlers.go", "contract_gen_test.go", "public_handlers.go"} {
		data := bytes.ReplaceAll(asset(projectAssets+name+".tmpl"), []byte(source), []byte("kimepop.local/"+spec.Name))
		formatted, err := format.Source(data)
		if err != nil {
			return err
		}
		files[name] = file{formatted, name == "contract_handlers.go" || name == "public_handlers.go"}
	}
	return files.apply(dir, "create-project", options{}, io.Discard)
}

// Publish a new tree as one directory. A workspace never replaces an
// existing checkout. Subsequent module changes use the usual per-service CLI.
func generateWorkspace(input, dest string, o options, out io.Writer) error {
	w, err := loadWorkspace(input)
	if err != nil {
		return err
	}
	if _, err = os.Lstat(dest); !os.IsNotExist(err) {
		return fmt.Errorf("workspace destination must be new")
	}
	count := 0
	var work strings.Builder
	work.WriteString("go 1.26.0\n\nuse (\n")
	for _, s := range w.services {
		if s.spec.Runtime == "go" {
			count++
			fmt.Fprintf(&work, "\t./services/%s\n", s.spec.Name)
		}
	}
	work.WriteString(")\n")
	if !o.jsonOutput {
		fmt.Fprintf(out, "%d services, %d Go, %d owners, %d operations on the gateway\n", len(w.services), count, len(w.owners), len(w.routes))
		if o.dry {
			return nil
		}
	}
	stage, err := os.MkdirTemp(filepath.Dir(dest), ".kimepop-workspace-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	if err = os.Mkdir(filepath.Join(stage, "services"), 0755); err != nil {
		return err
	}
	for _, s := range w.services {
		if err = s.write(filepath.Join(stage, "services", s.spec.Name)); err != nil {
			return fmt.Errorf("%s: %w", s.spec.Name, err)
		}
	}
	for k, v := range map[string][]byte{"go.work": []byte(work.String()), "routes.json": pretty(w.routes), "ownership.json": pretty(w.owners)} {
		if err = os.WriteFile(filepath.Join(stage, k), v, 0644); err != nil {
			return err
		}
	}
	for name, data := range w.packages {
		target := filepath.Join(stage, name)
		if err = os.MkdirAll(filepath.Dir(target), 0755); err != nil {
			return err
		}
		if err = os.WriteFile(target, data, 0644); err != nil {
			return err
		}
	}
	if err = w.writeInventory(stage); err != nil {
		return err
	}
	if o.jsonOutput || o.approve != "" {
		final, err := filepath.Abs(dest)
		if err != nil {
			return err
		}
		next, err := readRelease(stage)
		if err != nil {
			return err
		}
		digest := contentHash(pretty([]any{"create", final, next}))
		if o.jsonOutput {
			return workspaceReview(out, "create", "", stage, nil, next.Files, digest, false)
		}
		if digest != o.approve {
			return fmt.Errorf("missing or stale workspace approval")
		}
	}
	return os.Rename(stage, dest)
}
