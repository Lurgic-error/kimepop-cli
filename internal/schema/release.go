package schema

import (
	"errors"
	"regexp"
	"slices"
)

// FileRelease limits all downloads for this module to one approved immutable
// document and the creator of its parent record. Dates come from server time.
type FileRelease struct {
	Document   *DocumentPolicy  `json:"document,omitempty"`
	Delegation *DelegationCheck `json:"delegation,omitempty"`
	Version    int              `json:"version"`
	Field      string           `json:"field"`
	Approval   string           `json:"approval"`
	Granted    string           `json:"granted"`
	Minutes    int              `json:"minutes"`
}

func (m Module) ValidateRelease() error {
	p := m.Release
	if p == nil {
		return nil
	}
	invalid := errors.New("file release requires one document, independent approval and issue transitions, a revoke path and 1 to 1440 minutes")
	if !m.Files || !m.AuditTrail || m.WorkflowPolicy == nil || p.Version != 1 || p.Minutes < 1 || p.Minutes > 1440 || p.Approval == p.Granted || p.Granted == m.InitialStatus || p.Approval == m.InitialStatus || m.Fields[p.Field].Type != "document" || m.Fields[p.Field].Array || !slices.Contains(m.Statuses, p.Granted) || !slices.Contains(m.Statuses, p.Approval) || len(m.Transitions[p.Granted]) == 0 {
		return invalid
	}
	if p.Document != nil && !p.Document.Valid() {
		return errors.New("invalid document format, size or verification requirement")
	}
	if d := p.Delegation; d != nil {
		if d.Version != 1 || !providerKey.MatchString(d.Provider) || !providerModule.MatchString(d.Module) ||
			!collectionKey.MatchString(d.Collection) || !providerModule.MatchString(d.Purpose) || d.TimeoutMS < 100 || d.TimeoutMS > 5000 {
			return errors.New("invalid delegation provider, operation or timeout")
		}
		count := 0
		for name, a := range m.CustomActions {
			if slices.Contains(a.To, p.Granted) {
				if !slices.ContainsFunc(m.Routes, func(r Route) bool { return r.Action == name && !r.Bulk && r.Method == "PATCH" }) || len(a.From) != 1 || a.From[0] != p.Approval || len(a.To) != 1 || a.Async {
					return invalid
				}
				count++
			}
		}
		if count != 1 || slices.Contains(m.Actions, "changeStatus") {
			return errors.New("a delegated release needs one issue command and no generic status route")
		}
	}
	for name, f := range m.Fields {
		if f.ManagedFile() && name != p.Field {
			return invalid
		}
	}
	for _, stage := range []string{p.Approval, p.Granted} {
		found := false
		for from, next := range m.Transitions {
			if !slices.Contains(next, stage) {
				continue
			}
			if stage == p.Granted && from != p.Approval || !slices.ContainsFunc(m.WorkflowPolicy.Guards, func(g WorkflowGuard) bool { return g.From == from && g.To == stage && g.Independent }) {
				return invalid
			}
			found = true
		}
		if !found {
			return invalid
		}
	}
	return nil
}
func RequireRelease(m Module) Module {
	if m.Release == nil || m.ValidateRelease() != nil {
		panic("invalid file release policy")
	}
	return m
}

// DelegationCheck references a provider by logical name only. The operator
// supplies a private origin and a read-only identity at deployment.
type DelegationCheck struct {
	Version    int    `json:"version"`
	Provider   string `json:"provider"`
	Module     string `json:"module"`
	Collection string `json:"collection"`
	Purpose    string `json:"purpose"`
	TimeoutMS  int    `json:"timeoutMs"`
}

var providerKey = regexp.MustCompile("^[a-z][a-z0-9-]{0,62}$")
var providerModule = regexp.MustCompile("^[a-z][a-zA-Z0-9]{0,62}$")
var collectionKey = regexp.MustCompile("^[a-z][a-z0-9-]{0,69}$")

func (m Module) RequiredDelegation(action string) *DelegationCheck {
	if p := m.Release; p != nil && slices.Contains(m.CustomActions[action].To, p.Granted) {
		return p.Delegation
	}
	return nil
}
func RequireDelegation(m Module) Module {
	if m.Release == nil || m.Release.Delegation == nil {
		panic("missing delegation check")
	}
	return RequireRelease(m)
}
