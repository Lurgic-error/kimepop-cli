package application

import (
	"regexp"
	"strings"
	"time"
)

type Branding struct {
	LogoAsset    string `json:"logoAsset"`
	PrimaryColor string `json:"primaryColor"`
}

type LegalHold struct {
	Reference string `json:"reference"`
	Module    string `json:"module"`
	ID        string `json:"id"`
	PlacedBy  string `json:"placedBy,omitempty"`
}

var colorHex = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)

func (p TenantProfile) validPreservation() bool {
	if b := p.Branding; b != nil && (!roleName.MatchString(b.LogoAsset) || !colorHex.MatchString(b.PrimaryColor)) {
		return false
	}
	if n := p.MinimumRetentionDays; n != nil && (*n < 0 || *n > 36500) {
		return false
	}
	return len(p.Holds) <= 256 && len(p.ReleaseHolds) <= 256
}

// ReconcileHolds requires each previous hold to survive unchanged or to
// be explicitly released. Omitting a minimum never disables it.
func (p *TenantProfile) ReconcileHolds(previous TenantProfile) bool {
	if p.MinimumRetentionDays == nil {
		p.MinimumRetentionDays = previous.MinimumRetentionDays
	}
	old := map[string]LegalHold{}
	for _, h := range previous.Holds {
		old[h.Reference] = h
	}
	seen := map[string]bool{}
	for i, h := range p.Holds {
		if !caseReference.MatchString(h.Reference) || !roleName.MatchString(h.Module) || h.ID == "" || len(h.ID) > 256 || seen[h.Reference] {
			return false
		}
		seen[h.Reference] = true
		if prior, ok := old[h.Reference]; ok {
			if prior.Module != h.Module || prior.ID != h.ID || h.PlacedBy != "" && h.PlacedBy != prior.PlacedBy {
				return false
			}
			p.Holds[i] = prior
			delete(old, h.Reference)
		} else {
			if h.PlacedBy != "" {
				return false
			}
			p.Holds[i].PlacedBy = p.Operator
		}
	}
	for _, ref := range p.ReleaseHolds {
		h, ok := old[ref]
		if !ok || strings.EqualFold(h.PlacedBy, p.Operator) {
			return false
		}
		delete(old, ref)
	}
	return len(old) == 0
}

var ErrPreserved = Problem{Code: "BUSINESS_RULE_ERROR", Message: "Record under preservation"}

type Preservation struct {
	held map[[2]string]bool
	Days int
}

func (p TenantProfile) Preservation() Preservation {
	var rule Preservation
	if p.MinimumRetentionDays != nil {
		rule.Days = *p.MinimumRetentionDays
	}
	if len(p.Holds) > 0 {
		rule.held = map[[2]string]bool{}
		for _, h := range p.Holds {
			rule.held[[2]string{h.Module, h.ID}] = true
		}
	}
	return rule
}
func (p Preservation) Held(module, id string) bool { return p.held[[2]string{module, id}] }
func (p Preservation) Retain(created string, now time.Time) bool {
	if p.Days == 0 {
		return false
	}
	when, err := time.Parse(time.RFC3339Nano, created)
	return err != nil || now.Before(when.AddDate(0, 0, p.Days))
}
