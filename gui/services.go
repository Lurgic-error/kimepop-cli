package gui

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/scaffold"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Each generated service needs a distinct valid local port, including the issuer.
const firstServicePort = 3100

var reservedConsumer = regexp.MustCompile(`(?i)^(users?|roles?|sessions?|auth|iam|admins?)(/|$)`)
var ownedByIAM = regexp.MustCompile(`(?i)^(users|roles|sessions|auth)$`)

// Keep explicit aliases representable by the public workspace projection in
// web/public-field-name.mjs. Existing CLI declarations retain their names.
var nonPublicAlias = regexp.MustCompile(`(?i)password|passphrase|credential|token|secret|privatekey|apikey|authorization|encrypted|sensitive|passkey|recoverycode|mfakey|deliverykey|cookie|keymaterial|verifier|^(otp|iam|users?|(user)?roles?|permissions?|sessions?|accounts?|auth(entication)?)$`)

func consumerReviewerGrants(raw json.RawMessage) ([]string, error) {
	var behavior struct {
		Policy *schema.WorkflowPolicy `json:"workflowPolicy"`
	}
	if len(raw) > 0 && json.Unmarshal(raw, &behavior) != nil {
		return nil, generationHint("Check the workflow policy before issuing review permissions.")
	}
	grants := behavior.Policy.ReviewerGrants()
	for _, grant := range grants {
		if !scaffold.ConsumerPermission(grant) {
			return nil, generationHint("For a separate issuer, set a review permission such as review:finance. Clear the named role and use business grants only.")
		}
	}
	return grants, nil
}

// Omit iamRuntime to preserve the workspace's native issuer. An explicit
// empty or null value must not silently select another issuer.
type issuerRuntime string

type serviceProfile struct {
	Name     string `json:"name"`
	Runtime  string `json:"runtime"`
	Database string `json:"database"`
}
type serviceProfiles []serviceProfile

func (p *serviceProfiles) UnmarshalJSON(data []byte) error {
	var values []map[string]string
	if err := json.Unmarshal(data, &values); err != nil || values == nil {
		return errors.New("invalid service profiles")
	}
	result := make(serviceProfiles, 0, len(values))
	for _, row := range values {
		if len(row) != 3 || row["name"] == "" || row["runtime"] == "" || row["database"] == "" {
			return errors.New("expected service name, runtime and database")
		}
		result = append(result, serviceProfile{row["name"], row["runtime"], row["database"]})
	}
	*p = result
	return nil
}

func (r *issuerRuntime) UnmarshalJSON(data []byte) error {
	var value string
	if err := json.Unmarshal(data, &value); err != nil || value != "go" && value != "node" {
		return errors.New("invalid IAM runtime override")
	}
	*r = issuerRuntime(value)
	return nil
}

func (d design) services() ([]design, error) {
	bad := errors.New("invalid service placement or IAM profile")
	if d.IAMRuntime != "" && (d.IAM != "standalone" ||
		!(d.IAMRuntime == "go" && d.Runtime == "node" || d.IAMRuntime == "node" && d.Runtime == "go")) {
		return nil, bad
	}
	if d.IAM != "" && d.IAM != "standalone" && d.IAM != "embedded" && d.IAM != "none" || d.Enterprise && (d.IAM == "standalone" || d.IAM == "embedded") {
		return nil, bad
	}
	validDB := func(name string) bool {
		return name == "postgres" || name == "sqlite" || name == "mongodb" || name == "mysql"
	}
	if d.IAM == "embedded" && !validDB(d.Database) || d.IAMDatabase != "" && (d.IAM != "standalone" || !validDB(string(d.IAMDatabase))) {
		return nil, bad
	}
	primary := d
	primary.IAMRuntime = ""
	primary.IAMDatabase = ""
	primary.ServiceProfiles = nil
	primary.Modules = nil
	if primary.IAM != "embedded" {
		primary.IAM = ""
	}
	services := []design{primary}
	owners := map[string]int{strings.ToLower(d.Name): 0}
	type routeKey struct {
		service         int
		parent, segment string
	}
	overrides := map[routeKey]bool{}
	entities := map[routeKey]bool{}
	shared := d.IAM == "embedded" || d.IAM == "standalone"
	expiry, notices := map[int]bool{}, map[int]bool{}
	for _, m := range d.Modules {
		name := m.Service
		if name == "" {
			name = d.Name
		}
		if !project.MatchString(name) {
			return nil, bad
		}
		k := strings.ToLower(name)
		index, ok := owners[k]
		if !ok {
			index = len(services)
			owners[k] = index
			services = append(services, design{Name: name, Runtime: d.Runtime, Database: d.Database, Enterprise: d.Enterprise})
		}
		if services[index].Name != name {
			return nil, bad
		}
		entity, plural, route, valid := m.Plural.resolve(m.Name, m.Singular)
		if !valid || shared && (reservedConsumer.MatchString(plural) || m.Singular != "" && reservedConsumer.MatchString(entity)) {
			return nil, bad
		}
		if m.Singular != "" {
			if nonPublicAlias.MatchString(entity) {
				return nil, bad
			}
			switch entity {
			case "constructor", "prototype", "toString", "hasOwnProperty", "valueOf", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "id", "status", "isArchived", "archivedAt", "archivedBy", "archiveReason", "createdAt", "createdBy", "lastModifiedAt", "lastModifiedBy", "version", "metadata":
				return nil, bad
			}
		}
		entityKey := routeKey{service: index, segment: strings.ToLower(entity)}
		if shared {
			entityKey.service = -1
		}
		if previous, exists := entities[entityKey]; exists && (previous || m.Singular != "") {
			return nil, bad
		}
		entities[entityKey] = m.Singular != ""
		if (d.IAM == "standalone" || d.IAM == "embedded" && index != 0) && reservedConsumer.MatchString(m.Name) ||
			index == 0 && d.IAM == "embedded" && ownedByIAM.MatchString(m.Name) {
			return nil, bad
		}
		if d.IAM == "standalone" || d.IAM == "embedded" && index != 0 {
			if _, err := consumerReviewerGrants(m.Behavior); err != nil {
				return nil, err
			}
		}
		// A collection override must not take a sibling's route. Separate
		// services and parent modules have their own URL namespaces.
		var behavior struct {
			BasePath string `json:"basePath"`
			Schedule *struct {
				ExpireFrom   schema.ExpirySource `json:"expireFrom"`
				Notification json.RawMessage     `json:"notification"`
			} `json:"schedule"`
		}
		if len(m.Behavior) != 0 && json.Unmarshal(m.Behavior, &behavior) != nil {
			return nil, bad
		}
		if s := behavior.Schedule; s != nil {
			notices[index] = notices[index] || len(s.Notification) > 0
			if s.ExpireFrom != "" {
				if d.Enterprise || d.IAM == "standalone" || d.IAM == "embedded" && index != 0 {
					return nil, generationHint("Scheduled expiry requires a dedicated JWT service. Linked issuers cannot issue worker credentials.")
				}
				if expiry[index] {
					return nil, generationHint("Use one expiry timer per service.")
				}
				expiry[index] = true
			}
			if expiry[index] && notices[index] {
				return nil, generationHint("Use a separate service for expiry timers and notification profiles.")
			}
		}
		if behavior.BasePath != "" {
			route = behavior.BasePath
		}
		key := routeKey{index, path.Dir(m.Name), route}
		named := m.Singular != "" || plural != ""
		if previous, exists := overrides[key]; exists && (previous || named) {
			return nil, bad
		}
		overrides[key] = named
		services[index].Modules = append(services[index].Modules, m)
	}
	// Apply explicit choices after ownership is established. Unknown
	// service names must never create a project or redirect a module.
	custom := map[int]bool{}
	for _, p := range d.ServiceProfiles {
		index, ok := owners[strings.ToLower(p.Name)]
		if d.Enterprise || !ok || index == 0 || custom[index] || services[index].Name != p.Name ||
			p.Runtime != "go" && p.Runtime != "node" ||
			!validDB(p.Database) && !(p.Runtime == "go" && (p.Database == "oracle" || p.Database == "sqlserver")) {
			return nil, bad
		}
		custom[index] = true
		services[index].Runtime = p.Runtime
		services[index].Database = p.Database
	}
	for _, service := range services {
		for _, module := range service.Modules {
			if module.Files && service.Runtime != "go" {
				return nil, bad
			}
		}
	}
	if d.IAM == "standalone" {
		if _, ok := owners["identity"]; ok {
			return nil, bad
		}
		runtime := d.Runtime
		if d.IAMRuntime != "" {
			runtime = string(d.IAMRuntime)
		}
		db := "postgres"
		if d.IAMDatabase != "" {
			db = string(d.IAMDatabase)
		} else if runtime == "node" {
			db = "mongodb"
		} else if d.Database == "sqlite" {
			db = "sqlite"
		}
		services = append(services, design{Name: "identity", Runtime: runtime, Database: db, IAM: "embedded"})
	}
	if len(services) > 65535-firstServicePort+1 {
		return nil, bad
	}
	return services, nil
}

var permissionLine = regexp.MustCompile(`:\s*"([a-zA-Z0-9_.-]+(:[a-zA-Z0-9_.-]+)+)"`)

func (d design) projectFiles(services []design) (map[string][]byte, error) {
	manifest := make([]map[string]any, len(services))
	for i, service := range services {
		owned := make([]string, 0, len(service.Modules))
		for _, m := range service.Modules {
			owned = append(owned, m.Name)
		}
		manifest[i] = map[string]any{"name": service.Name, "database": service.Database, "runtime": service.Runtime, "port": firstServicePort + i, "identity": service.IAM == "embedded", "owns": owned}
	}
	files := map[string][]byte{}
	if len(services) > 1 {
		data, err := json.MarshalIndent(map[string]any{"services": manifest}, "", "  ")
		if err != nil {
			return nil, err
		}
		files["services.json"] = append(data, '\n')
		readme, err := web.ReadFile("web/SERVICES.md")
		if err != nil {
			return nil, err
		}
		files["README.md"] = readme
	}
	if len(d.Architecture) > 0 {
		var doc architectureDocument
		if json.Unmarshal(d.Architecture, &doc) != nil || d.validateDeliveries(doc) != nil {
			return nil, generationHint("Review the project architecture, mapped fields, operation permissions and delivery routes.")
		}
		extras, err := architectureFiles(manifest, d.Architecture)
		if err != nil {
			return nil, generationHint("Check the project identity, service owners and integration contracts.")
		}
		for name, data := range extras {
			if _, exists := files[name]; exists || !archiveName(name) {
				return nil, generationHint("Invalid or conflicting project file path.")
			}
			files[name] = data
		}
	}
	return files, nil
}

// Build a single new owner. The primary service stays first in the manifest
// even when it hosts IAM and must wait for the permission catalogue.
func (service design) buildOwner(ctx context.Context, parent, goCLI string, collect bool, grants []string) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	cli := goCLI
	var prefix []string
	if service.Runtime == "node" {
		cli = "kimepop"
		if script := os.Getenv("KIMEPOP_NODE_CLI"); script != "" {
			cli = "node"
			prefix = []string{script}
		}
	}
	root := filepath.Join(parent, service.Name)
	failed := generationHint(fmt.Sprintf("Could not generate %s. Check the CLI version, names, field types, references and statuses.", service.Name))
	run := func(dir, command string, input []byte) ([]byte, error) {
		cmd := exec.CommandContext(ctx, cli, append(slices.Clone(prefix), command)...)
		cmd.Dir = dir
		if input != nil {
			cmd.Stdin = bytes.NewReader(input)
		}
		data, err := cmd.Output()
		if errors.Is(err, exec.ErrNotFound) {
			return nil, generationHint("Install kimepop on PATH or set KIMEPOP_NODE_CLI to its bin/cli.js file.")
		}
		if err != nil {
			return nil, failed
		}
		return data, nil
	}
	if service.Runtime == "go" {
		if err := service.createGoService(parent); err != nil {
			return nil, failed
		}
	} else {
		modules := make([]map[string]any, 0, len(service.Modules))
		for _, m := range service.Modules {
			row := map[string]any{"name": m.Name, "domain": m.Domain, "statuses": m.Statuses, "fields": m.Fields}
			if m.Singular != "" {
				row["singular"] = m.Singular
			}
			if m.Plural != "" {
				row["plural"] = m.Plural
			}
			if len(m.Options) > 0 {
				row["options"] = m.Options
			}
			if len(m.Behavior) > 0 {
				row["behavior"] = m.Behavior
			}
			modules = append(modules, row)
		}
		input, err := json.Marshal(map[string]any{"name": service.Name, "runtime": "node", "database": service.Database, "modules": modules, "enterprise": service.Enterprise})
		if err != nil {
			return nil, err
		}
		if _, err := run(parent, "build-service", input); err != nil {
			return nil, err
		}
		for _, m := range service.Modules {
			if m.Singular == "" {
				continue
			}
			// A prior Node.js companion can silently ignore the batch key.
			entity, _, _, ok := m.Plural.resolve(m.Name, m.Singular)
			file, err := os.Lstat(filepath.Join(root, "src", "modules", m.Name, entity+".spec.js"))
			if !ok || err != nil || !file.Mode().IsRegular() {
				return nil, generationHint("Update the Node.js CLI to preserve the singular name.")
			}
		}
	}
	if service.IAM == "embedded" {
		if _, err := run(root, "add-iam", nil); err != nil {
			return nil, err
		}
		if collect {
			if grants == nil {
				grants = []string{}
			}
			data, err := json.MarshalIndent(grants, "", "  ")
			if err != nil {
				return nil, err
			}
			if err := os.WriteFile(filepath.Join(root, ".kimepop", "consumer-permissions.json"), append(data, '\n'), 0600); err != nil {
				return nil, err
			}
			if _, err := run(root, "generate", nil); err != nil {
				return nil, err
			}
		}
		return nil, nil
	}
	if !collect {
		return nil, nil
	}
	offered := map[string]bool{}
	for _, m := range service.Modules {
		names, err := consumerReviewerGrants(m.Behavior)
		if err != nil {
			return nil, err
		}
		for _, name := range names {
			offered[name] = true
		}
	}
	if service.Runtime == "go" {
		data, err := run(root, "routes", nil)
		if err != nil {
			return nil, err
		}
		var routes []struct{ Permission string }
		if err := json.Unmarshal(data, &routes); err != nil {
			return nil, err
		}
		for _, route := range routes {
			if route.Permission != "" && !strings.Contains(route.Permission, "*") {
				offered[route.Permission] = true
			}
		}
	} else {
		for _, m := range service.Modules {
			text, err := os.ReadFile(filepath.Join(root, "src/modules", m.Name, "_generated/permissions.js"))
			if err != nil {
				return nil, err
			}
			for _, match := range permissionLine.FindAllSubmatch(text, -1) {
				offered[string(match[1])] = true
			}
		}
	}
	return slices.Sorted(maps.Keys(offered)), nil
}
