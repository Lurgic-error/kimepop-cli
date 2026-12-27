package gui

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"regexp"
	"strings"
	"unicode"
)

// A project name is a label, never a directory. The manifest of physical
// services, compiled separately, is authoritative for paths and ownership.
type architectureDocument struct {
	Version int `json:"version"`
	Project struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		Description string `json:"description"`
		Version     string `json:"version"`
		Profile     string `json:"profile"`
	} `json:"project"`
	Services []struct {
		ID       string          `json:"id"`
		Name     string          `json:"name"`
		Label    string          `json:"label"`
		Owner    string          `json:"owner"`
		Unit     string          `json:"unit"`
		Domains  []string        `json:"domains"`
		X        int             `json:"x"`
		Y        int             `json:"y"`
		Archived bool            `json:"archived"`
		Setup    json.RawMessage `json:"setup,omitempty"`
	} `json:"services"`
	Resources []struct {
		ID            string            `json:"id"`
		Service       string            `json:"service"`
		Name          string            `json:"name"`
		Fields        map[string]string `json:"fields"`
		Archived      bool              `json:"archived"`
		LogicalDomain json.RawMessage   `json:"logicalDomain,omitempty"`
	} `json:"resources"`
	Relations    *[]map[string]any `json:"relations,omitempty"`
	Integrations []map[string]any  `json:"integrations"`
	Requirements []struct {
		ID             string          `json:"id"`
		Service        string          `json:"service"`
		Module         string          `json:"module"`
		Operation      string          `json:"operation"`
		Workflow       string          `json:"workflow"`
		Rule           string          `json:"rule"`
		Test           string          `json:"test"`
		Owner          string          `json:"owner"`
		Criteria       string          `json:"criteria"`
		Disposition    json.RawMessage `json:"disposition,omitempty"`
		Reason         json.RawMessage `json:"reason,omitempty"`
		Implementation json.RawMessage `json:"implementation,omitempty"`
	} `json:"requirements"`
}

var (
	externalRef         = regexp.MustCompile(`^external:[A-Za-z][\w-]{0,62}$`)
	relationPath        = regexp.MustCompile(`^/[A-Za-z0-9_{}/-]*$`)
	relationEvidence    = regexp.MustCompile(`^[\w./#-]+$`)
	architectureID      = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	architectureField   = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)*$`)
	architectureFieldID = regexp.MustCompile(`^f[a-zA-Z0-9]{1,32}$`)
	architectureReqID   = regexp.MustCompile(`^[A-Za-z][a-zA-Z0-9_.-]{0,79}$`)
	privateSetting      = regexp.MustCompile(`(?i)(-----BEGIN .*PRIVATE KEY|bearer\s+\S+|(password|secret|api[_-]?key|access[_-]?token|authorization)\s*[:=]|://[^/\s]+:[^/\s]+@|eyJ[\w-]+\.eyJ[\w-]+\.)`)
)

// These names document an existing dependency. They never configure a
// generated service, credentials or a grant.
func validSafeguards(value any) bool {
	policy, ok := value.(map[string]any)
	if !ok || len(policy) != 3 {
		return false
	}
	switch policy["authentication"] {
	case "unknown", "none", "mtls", "bearer", "signed":
	default:
		return false
	}
	switch policy["failure"] {
	case "unknown", "none", "reject", "retry", "fallback", "queue":
	default:
		return false
	}
	switch policy["access"] {
	case "unknown", "permitted", "denied", "database":
		return true
	}
	return false
}

func safeArchitectureText(v string, limit int, optional bool) bool {
	return (optional || strings.TrimSpace(v) != "") && len([]rune(v)) <= limit && !privateSetting.MatchString(v) && strings.IndexFunc(v, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }) < 0
}

func architectureFiles(services []map[string]any, raw json.RawMessage) (map[string][]byte, error) {
	invalid := errors.New("check the project identity, service ownership and integration contracts")
	var doc architectureDocument
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if !json.Valid(raw) || dec.Decode(&doc) != nil || doc.Version != 1 || doc.Services == nil || doc.Resources == nil || doc.Requirements == nil || doc.Integrations == nil || len(doc.Services) != len(services) {
		return nil, invalid
	}
	p := doc.Project
	switch p.Profile {
	case "simple", "business", "monolith", "distributed":
	default:
		return nil, invalid
	}
	if !architectureID.MatchString(p.ID) || !safeArchitectureText(p.Name, 120, false) || !safeArchitectureText(p.Description, 2000, true) || !safeArchitectureText(p.Version, 64, false) {
		return nil, invalid
	}
	serviceNames, owned := map[string]bool{}, map[string]string{}
	profiles := make(map[string]map[string]any, len(services))
	for _, s := range services {
		name, ok := s["name"].(string)
		modules, okList := s["owns"].([]string)
		if !ok || !okList || !project.MatchString(name) || serviceNames[name] {
			return nil, invalid
		}
		serviceNames[name] = true
		profiles[name] = s
		for _, m := range modules {
			owned[name+"/"+m] = name
		}
	}
	ids := map[string]bool{p.ID: true}
	addID := func(id string) bool {
		if !architectureID.MatchString(id) || ids[id] {
			return false
		}
		ids[id] = true
		return true
	}
	seen := map[string]bool{}
	domains := make(map[string]map[string]bool, len(services))
	for i, s := range doc.Services {
		if !addID(s.ID) || !serviceNames[s.Name] || seen[s.Name] || s.Domains == nil || !safeArchitectureText(s.Label, 120, false) || !safeArchitectureText(s.Owner, 120, true) || !safeArchitectureText(s.Unit, 120, false) || s.X < 0 || s.Y < 0 || s.X > 1000000 || s.Y > 1000000 {
			return nil, invalid
		}
		domains[s.Name] = make(map[string]bool, len(s.Domains))
		for _, domain := range s.Domains {
			if !safeArchitectureText(domain, 120, false) || domains[s.Name][domain] {
				return nil, invalid
			}
			domains[s.Name][domain] = true
		}
		if len(s.Setup) > 0 {
			checked := portableSetup(s.Setup, profiles[s.Name])
			if checked == nil {
				return nil, invalid
			}
			doc.Services[i].Setup = checked
		}
		seen[s.Name] = true
	}
	if len(doc.Resources) != len(owned) {
		return nil, invalid
	}
	seen = map[string]bool{}
	for _, m := range doc.Resources {
		if !addID(m.ID) || seen[m.Service+"/"+m.Name] || !serviceNames[m.Service] || owned[m.Service+"/"+m.Name] != m.Service || m.Fields == nil {
			return nil, invalid
		}
		seen[m.Service+"/"+m.Name] = true
		if len(m.LogicalDomain) != 0 {
			var domain string
			if json.Unmarshal(m.LogicalDomain, &domain) != nil || !domains[m.Service][domain] {
				return nil, invalid
			}
		}
		fields := map[string]bool{}
		for k, v := range m.Fields {
			if !architectureField.MatchString(k) || !architectureFieldID.MatchString(v) || fields[v] {
				return nil, invalid
			}
			fields[v] = true
		}
	}
	seen = map[string]bool{}
	for _, req := range doc.Requirements {
		if len(req.Implementation) > 0 && !checkImplementation(req.Implementation, &doc, profiles[req.Service], owned, req.Service, req.Module) {
			return nil, invalid
		}
		declared := len(req.Disposition) != 0 || len(req.Reason) != 0
		if !architectureReqID.MatchString(req.ID) || seen[req.ID] || !serviceNames[req.Service] || req.Module != "" && owned[req.Service+"/"+req.Module] != req.Service || !safeArchitectureText(req.Criteria, 2000, false) || !safeArchitectureText(req.Owner, 120, !declared) {
			return nil, invalid
		}
		if declared {
			var disposition, reason string
			if req.Test != "" || json.Unmarshal(req.Disposition, &disposition) != nil ||
				(disposition != "externalBlock" && disposition != "notApplicable") ||
				json.Unmarshal(req.Reason, &reason) != nil || !safeArchitectureText(reason, 600, false) {
				return nil, invalid
			}
		}
		for _, value := range []string{req.Operation, req.Workflow, req.Rule, req.Test} {
			if !safeArchitectureText(value, 180, true) {
				return nil, invalid
			}
		}
		seen[req.ID] = true
	}
	if doc.Relations != nil {
		servicesByID := map[string]string{}
		resourceOwners := map[string]string{}
		fieldIDs := map[string]map[string]bool{}
		for _, s := range doc.Services {
			servicesByID[s.ID] = s.Name
		}
		for _, m := range doc.Resources {
			resourceOwners[m.ID] = m.Service
			fieldIDs[m.ID] = map[string]bool{}
			for _, id := range m.Fields {
				fieldIDs[m.ID][id] = true
			}
		}
		if len(*doc.Relations) > 10000 {
			return nil, invalid
		}
		distinct := map[string]bool{}
		for _, link := range *doc.Relations {
			if policy, present := link["safeguards"]; present {
				if len(link) != 15 || !validSafeguards(policy) {
					return nil, invalid
				}
			} else if len(link) != 14 {
				return nil, invalid
			}
			if _, ok := link["proposal"].(bool); !ok {
				return nil, invalid
			}
			values := map[string]string{}
			for _, k := range strings.Fields("id from to kind contract version resource field method path permission description evidence") {
				v, ok := link[k].(string)
				limit := 160
				if k == "description" {
					limit = 512
				}
				if !ok || !safeArchitectureText(v, limit, true) {
					return nil, invalid
				}
				values[k] = v
			}
			from, to, res, field := values["from"], values["to"], values["resource"], values["field"]
			if !addID(values["id"]) || from == to || servicesByID[from] == "" || servicesByID[to] == "" && !externalRef.MatchString(to) || res != "" && (resourceOwners[res] == "" || resourceOwners[res] != servicesByID[to]) || field != "" && !fieldIDs[res][field] {
				return nil, invalid
			}
			switch values["kind"] {
			case "http", "rpc", "identifier", "external", "event", "data":
			default:
				return nil, invalid
			}
			switch values["method"] {
			case "", "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS":
			default:
				return nil, invalid
			}
			if v := values["path"]; v != "" && !relationPath.MatchString(v) {
				return nil, invalid
			}
			if v := values["evidence"]; v != "" && (!relationEvidence.MatchString(v) || strings.Contains(v, "..") || strings.HasPrefix(v, "/")) {
				return nil, invalid
			}
			sig := strings.Join([]string{from, to, values["kind"], values["contract"], values["version"], values["method"], values["path"], res, field}, "\x00")
			if distinct[sig] {
				return nil, invalid
			}
			distinct[sig] = true
		}
	}
	files := map[string][]byte{}
	if len(doc.Integrations) > 0 {
		for _, s := range doc.Services {
			generated, err := integrationFiles(services, doc.Integrations, s.Name)
			if err != nil {
				return nil, invalid
			}
			for file, body := range generated {
				key := "services/" + s.Name + "/" + file
				if !fs.ValidPath(file) || !strings.HasPrefix(file, "integrations/") || strings.Contains(file, "\\") || files[key] != nil {
					return nil, invalid
				}
				files[key] = body
			}
		}
	}
	// Re-encode the checked structure. Unrecognized inputs must never be copied
	// as additional files or configuration.
	encoded, err := json.Marshal(doc)
	if err != nil {
		return nil, invalid
	}
	files["project.kimepop.json"] = append(encoded, '\n')
	return files, nil
}
