package scaffold

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/contractgen"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
)

const packageAssets = projectAssets + "packages/"

var audienceName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,62}$`)

type clientPackage struct {
	Operations map[string]object `json:"operations"`
	Rules      []object          `json:"rules"`
	indexes    map[string]int
	types      strings.Builder
	routes     []object
	screens    map[string]object
}

func asMap(v any) object      { m, _ := v.(object); return m }
func asList(v any) []any      { a, _ := v.([]any); return a }
func quoteTS(s string) string { b, _ := json.Marshal(s); return string(b) }

// Use the already checked OpenAPI subset. Drop examples, defaults, descriptions
// and free-form extensions before publishing executable validation rules.
func clientShape(src object) (object, string) {
	dst := object{}
	for _, key := range strings.Fields("type enum format minLength maxLength minItems maxItems minimum maximum pattern required") {
		if src[key] != nil {
			dst[key] = src[key]
		}
	}
	switch src["type"] {
	case "object":
		var fields []string
		props := asMap(src["properties"])
		out := object{}
		for _, k := range slices.Sorted(maps.Keys(props)) {
			rule, typ := clientShape(asMap(props[k]))
			out[k] = rule
			optional := "?"
			if slices.Contains(asList(src["required"]), any(k)) {
				optional = ""
			}
			fields = append(fields, quoteTS(k)+optional+": "+typ)
		}
		dst["properties"], dst["additionalProperties"] = out, false
		if len(fields) == 0 {
			return dst, "Record<string, never>"
		}
		return dst, "{" + strings.Join(fields, "; ") + "}"
	case "array":
		item, typ := clientShape(asMap(src["items"]))
		dst["items"] = item
		return dst, "Array<" + typ + ">"
	case "integer", "number":
		return dst, "number"
	case "boolean":
		return dst, "boolean"
	case "string":
		var choices []string
		for _, v := range asList(src["enum"]) {
			choices = append(choices, quoteTS(v.(string)))
		}
		if len(choices) > 0 {
			return dst, strings.Join(choices, " | ")
		}
		return dst, "string"
	}
	return dst, "never"
}

func (p *clientPackage) rule(v object) (int, string) {
	shape, typ := clientShape(v)
	b, _ := json.Marshal(shape)
	if i, ok := p.indexes[string(b)]; ok {
		return i, typ
	}
	i := len(p.Rules)
	p.Rules = append(p.Rules, shape)
	p.indexes[string(b)] = i
	return i, typ
}

func contentSchema(v any) object {
	return asMap(asMap(asMap(asMap(v)["content"])["application/json"])["schema"])
}

func (p *clientPackage) add(s serviceSpec, d serviceDesign, op core.Operation, item, method object) error {
	row := d.Routes[op.ID]
	if p.Operations[op.ID] != nil || op.Method != row["Method"] || op.Path != row["Path"] || op.Permission != row["Permission"] || method["operationId"] != op.ID {
		return fmt.Errorf("duplicate or inconsistent client operation %s", op.ID)
	}
	params := map[string]object{}
	for _, v := range slices.Concat(asList(item["parameters"]), asList(method["parameters"])) {
		a := asMap(v)
		key := a["in"].(string) + "/" + a["name"].(string)
		if a["in"] == "header" {
			key = strings.ToLower(key)
			if key != "header/idempotency-key" && key != "header/if-match" {
				return fmt.Errorf("unreviewed client header for %s", op.ID)
			}
		}
		params[key] = a
	}
	props := object{}
	var required []any
	for _, group := range []string{"path", "query", "header"} {
		fields := object{}
		var needs []any
		for _, key := range slices.Sorted(maps.Keys(params)) {
			a := params[key]
			if a["in"] != group {
				continue
			}
			name := a["name"].(string)
			fields[name] = a["schema"]
			if a["required"] == true {
				needs = append(needs, name)
			}
		}
		if len(fields) > 0 {
			part := object{"type": "object", "properties": fields}
			if len(needs) > 0 {
				part["required"] = needs
				required = append(required, group)
			}
			props[group] = part
		}
	}
	if body := contentSchema(method["requestBody"]); body != nil {
		props["body"] = body
		required = append(required, "body")
	}
	input := object{"type": "object", "properties": props}
	if len(required) > 0 {
		input["required"] = required
	}
	in, req := p.rule(input)
	status := 0
	var response object
	for code, v := range asMap(method["responses"]) {
		if strings.HasPrefix(code, "2") {
			status, _ = strconv.Atoi(code)
			response = contentSchema(v)
		}
	}
	out, res := -1, "void"
	if response != nil {
		out, res = p.rule(response)
	}
	p.Operations[op.ID] = object{"method": op.Method, "path": op.Path, "anonymous": op.Anonymous, "status": status, "input": in, "output": out}
	fmt.Fprintf(&p.types, "  %s: { input: %s; output: %s }\n", quoteTS(op.ID), req, res)
	p.routes = append(p.routes, object{"service": s.Name, "operation": op.ID, "method": op.Method, "path": op.Path, "permission": op.Permission, "anonymous": op.Anonymous, "ifMatch": op.IfMatch, "idempotencyKey": op.Idempotent})
	if err := p.form(s, d, op, params, asMap(props["body"])); err != nil {
		return err
	}
	// Only project screens with a compatible queue and detail contract.
	if op.Method == "GET" && !op.Anonymous && (op.Permission == "queue" || op.Permission == "read") {
		for _, id := range s.Owns {
			if row["Workflow"] != id && (row["Workflow"] != "" || !strings.HasPrefix(op.ID, id+"_")) {
				continue
			}
			screen := p.screen(id, s, d)
			properties := asMap(response["properties"])
			if op.Permission == "queue" && asMap(properties["rows"])["type"] == "array" && len(required) == 0 {
				screen["queue"] = op.ID
				screen["search"] = params["query/q"] != nil
				screen["cursor"] = params["query/cursor"] != nil
			}
			if op.Permission == "read" && len(required) == 1 && required[0] == "path" && asMap(properties["record"])["type"] == "object" {
				keys := asMap(asMap(props["path"])["properties"])
				if len(keys) == 1 {
					screen["read"] = op.ID
					screen["param"] = slices.Sorted(maps.Keys(keys))[0]
				}
			}
		}
	}
	return nil
}

func (w *workspacePlan) registerPackages() error {
	w.packages = map[string][]byte{}
	clients := map[string]*clientPackage{}
	for _, s := range w.services {
		var d serviceDesign
		if json.Unmarshal(s.spec.Metadata, &d) != nil || d.Service["Service"] != s.spec.Name {
			return errors.New("register packages require matching service metadata")
		}
		if err := w.addDeployment(s, d); err != nil {
			return err
		}
		if s.spec.OpenAPI == "" {
			continue
		}
		if s.spec.Architecture != "strict" {
			return errors.New("register clients require strict contracts")
		}
		raw := s.files["openapi.json"].data
		if err := checkAudiences(raw, &d); err != nil {
			return err
		}
		doc, err := contractgen.ResolveLocal(raw)
		if err != nil {
			return err
		}
		for _, op := range s.operations {
			if op.Private {
				continue
			}
			audience := d.Routes[op.ID]["Authentication"]
			if !audienceName.MatchString(audience) || op.Anonymous != (audience == "anonymous") {
				return errors.New("invalid client audience")
			}
			scheme := asMap(asMap(asMap(doc["components"])["securitySchemes"])[audience])
			if !op.Anonymous && (scheme["type"] != "http" || scheme["scheme"] != "bearer") {
				return fmt.Errorf("register client %s requires an explicit bearer transport", audience)
			}
			key := strings.ToLower(audience)
			if clients[key] == nil {
				clients[key] = &clientPackage{Operations: map[string]object{}, indexes: map[string]int{}, screens: map[string]object{}}
			}
			p := clients[key]
			if len(p.routes) > 0 && p.routes[0]["audience"] != audience {
				return errors.New("ambiguous client audience")
			}
			item := asMap(asMap(doc["paths"])[strings.TrimPrefix(op.Path, strings.TrimSuffix(s.spec.BasePath, "/"))])
			if err := p.add(s.spec, d, op, item, asMap(item[strings.ToLower(op.Method)])); err != nil {
				return err
			}
			p.routes[len(p.routes)-1]["audience"] = audience
		}
	}
	for _, key := range slices.Sorted(maps.Keys(clients)) {
		p := clients[key]
		var screens []object
		for _, id := range slices.Sorted(maps.Keys(p.screens)) {
			sc := p.screens[id]
			if sc["queue"] != nil && sc["read"] != nil {
				screens = append(screens, sc)
			}
		}
		prefix := "web/clients/" + key
		w.packages[prefix+".json"] = pretty(p)
		w.packages[prefix+".ts"] = []byte(fmt.Sprintf(`import { connect, type Options } from "../transport"
import { operations } from "./%[1]s.json"
import validators from "../validation/%[1]s.mjs"
export interface Operations {
%[2]s}
export function createClient(options: Options) {
  return connect<Operations>(operations, validators, options)
}
`, key, p.types.String()))
		if len(screens) > 0 {
			w.packages[prefix+".screens.json"] = pretty(screens)
			w.packages["web/portals/"+key+".tsx"] = []byte(strings.ReplaceAll(string(asset(packageAssets+"portal.tsx.tmpl")), "AUDIENCE", key))
		}
		w.packages["deploy/gateway/"+key+".json"] = pretty(p.routes)
	}
	w.packages["web/choices.css"] = asset("internal/core/portal/choices.css")
	for _, name := range strings.Fields("transport.ts Workspace.tsx Forms.tsx fields.tsx forms.css workspace.css build.mjs tsconfig.json package.json package-lock.json README.md") {
		w.packages["web/"+name] = asset(packageAssets + name + ".tmpl")
	}
	w.packages["deploy/render.py"] = asset(packageAssets + "render.py.tmpl")
	return nil
}
