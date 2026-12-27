package schema

import (
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// RequirePortal prevents an older runtime from silently dropping register settings.
func RequirePortal(m Module) Module {
	if m.Portal == nil {
		panic("missing portal")
	}
	if err := m.ValidatePortal(); err != nil {
		panic(err)
	}
	return m
}

// RequireTimeline prevents older portal binaries from dropping configured history.
func RequireTimeline(m Module) Module {
	if m.Portal == nil || !m.Portal.Timeline {
		panic("missing portal timeline")
	}
	return RequirePortal(m)
}

// Portal defines a presentation, never an authority to read or write data.
type Portal struct {
	Application    string   `json:"application,omitempty"`
	Dashboard      bool     `json:"dashboard,omitempty"`
	Administration bool     `json:"administration,omitempty"`
	Timeline       bool     `json:"timeline,omitempty"`
	Version        int      `json:"version"`
	Title          string   `json:"title"`
	Commands       []string `json:"commands,omitempty"`
	Columns        []string `json:"columns"`
}

// RequirePortalOptions prevents older generated services dropping application settings.
func RequirePortalOptions(m Module) Module {
	if m.Portal == nil || (!m.Portal.Dashboard && !m.Portal.Administration && m.Portal.Application == "") {
		panic("missing portal settings")
	}
	return RequirePortal(m)
}

func (m Module) ValidatePortal() error {
	p := m.Portal
	if p == nil {
		return nil
	}
	if m.IAM || strings.Contains(m.Path, "{") || p.Version != 1 || p.Title == "" || strings.TrimSpace(p.Title) != p.Title || utf8.RuneCountInString(p.Title) > 80 || strings.IndexFunc(p.Title, unicode.IsControl) >= 0 || len(p.Columns) == 0 || len(p.Columns) > 24 {
		return fmt.Errorf("%s: invalid portal register", m.Key)
	}
	if strings.TrimSpace(p.Application) != p.Application || utf8.RuneCountInString(p.Application) > 80 || strings.IndexFunc(p.Application, unicode.IsControl) >= 0 {
		return fmt.Errorf("%s: invalid portal application name", m.Key)
	}
	if p.Timeline && (!m.AuditTrail || !slices.ContainsFunc(m.Routes, func(r Route) bool {
		return r.Action == "auditHistory" && r.Method == "GET" && r.Permission != "" && r.Path == m.Path+"/{"+m.ID+"}/audit"
	})) {
		return fmt.Errorf("%s: enable audit history for the timeline", m.Key)
	}
	for _, name := range []string{"list", "find"} {
		if !slices.ContainsFunc(m.Routes, func(r Route) bool { return r.Action == name && !r.Bulk && r.Method == "GET" && r.Permission != "" }) {
			return fmt.Errorf("%s: portal needs %s", m.Key, name)
		}
	}
	for i, name := range p.Commands {
		a, ok := m.CustomActions[name]
		if !ok || slices.Contains(p.Commands[:i], name) || len(a.Input) != 0 || a.Builtin != "" || a.Async || a.Target != "" && a.Target != "record" || len(a.From) == 0 || len(a.To) != 1 || a.Method != "PATCH" || strings.ContainsAny(a.Path, "/{}?#%") || a.Path == "" || a.Path == "." || a.Path == ".." || !slices.ContainsFunc(m.Routes, func(r Route) bool {
			return !r.Bulk && r.Permission != "" && r.Action == name && r.Method == a.Method && r.Path == m.Path+"/{"+m.ID+"}/"+a.Path
		}) {
			return fmt.Errorf("%s: invalid portal command %s", m.Key, name)
		}
	}
	for i, k := range p.Columns {
		f, ok := m.Fields[k]
		if !ok || !f.Public() || f.ReadPermission != "" || f.Array || slices.Contains(p.Columns[:i], k) || !slices.Contains([]string{"string", "text", "integer", "number", "boolean", "email", "phone", "dateOnly", "decimal", "percentage", "uuid", "ref", "enum"}, f.Type) {
			return fmt.Errorf("%s: invalid portal column %s", m.Key, k)
		}
	}
	return nil
}
