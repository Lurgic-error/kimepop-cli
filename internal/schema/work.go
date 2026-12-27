package schema

import (
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"time"
	"unicode/utf8"
)

// Scenarios are test inputs. They never grant access or affect the business policy.
type RuleScenario struct {
	Requests     ScenarioRequests `json:"requests,omitempty"`
	ID           string           `json:"id"`
	Rule         string           `json:"rule"`
	At           string           `json:"at"`
	Facts        map[string]any   `json:"facts"`
	Expected     string           `json:"expected"`
	ExpectedPath ScenarioPath     `json:"expectedPath,omitempty"`
}

// Omission keeps legacy outcome-only checks. Explicit null or empty values
// must never silently drop an authored reason from a generated test.
type ScenarioPath string

func (p *ScenarioPath) UnmarshalJSON(raw []byte) error {
	var value string
	if err := json.Unmarshal(raw, &value); err != nil || value == "" {
		return errors.New("invalid scenario reason")
	}
	*p = ScenarioPath(value)
	return nil
}

func (p ScenarioPath) validFor(rule WorkflowRule) bool {
	switch p {
	case "", "unknown", "inactive":
		return true
	case "condition:true", "condition:false":
		return rule.Match == ""
	case "unmatched":
		return rule.Match != ""
	}
	for i := range rule.Outcomes {
		if p == ScenarioPath("case:"+strconv.Itoa(i+1)) {
			return true
		}
	}
	return false
}

type DeadlineSchedule struct {
	Notification *DeadlineNotification `json:"notification,omitempty"`
	ExpireFrom   ExpirySource          `json:"expireFrom,omitempty"`
	Zone         string                `json:"zone,omitempty"`
	Backoff      int                   `json:"backoff,omitempty"`
	SkipAfter    int                   `json:"skipAfter,omitempty"`
	Version      int                   `json:"version"`
	First        string                `json:"first"`
	Minutes      int                   `json:"minutes"`
	Attempts     int                   `json:"attempts"`
}

func workTime(s string) bool {
	_, err := time.Parse(time.RFC3339Nano, s)
	return err == nil && workflowTimestamp.MatchString(s) && s[:4] != "0000"
}

// Keep aggregate fixtures bounded. The ordinary field validator checks item
// types, precision, declared list lengths and uniqueness. Null remains distinct
// from an omitted value so a test can exercise completeness conditions.
func validScenarioValue(f Field, value any) bool {
	if f.ReadPermission != "" || f.WritePermission != "" {
		return false
	}
	if value == nil {
		return true
	}
	if f.Array {
		items, ok := value.([]any)
		if !ok || len(items) > 32 {
			return false
		}
		for _, item := range items {
			if text, ok := item.(string); ok && utf8.RuneCountInString(text) > 256 {
				return false
			}
		}
	}
	return f.Validate(value) == nil
}

func (m Module) ValidateWork() error {
	if err := m.validateRuleLibrary(); err != nil {
		return err
	}
	if m.Schedule == nil && m.Scenarios == nil {
		return nil
	}
	p := m.WorkflowPolicy
	if p == nil || m.IAM || len(m.Scenarios) > 32 {
		return errors.New("checks require business workflow rules and at most 32 scenarios")
	}
	if s := m.Schedule; s != nil {
		if s.ExpireFrom != "" && !m.SupportsExpiry() {
			return errors.New("scheduled expiry requires one non-interactive transition to expired on a simple top-level module, a wait and a finite deadline")
		}
		if !s.validTiming(p.Calendar) || s.Notification != nil && !s.Notification.Valid() {
			return errors.New("invalid time zone, working day, skip window or retry delay")
		}
		if s.Notification != nil && !slices.ContainsFunc(p.Guards, s.Notification.MatchesGuard) {
			return errors.New("choose an existing transition with a deadline for notifications")
		}
		if !slices.ContainsFunc(p.Guards, func(g WorkflowGuard) bool { return g.WithinMinutes > 0 }) || s.Version < 1 || s.Version > 2147483647 || !workTime(s.First) || s.Minutes < 0 || s.Minutes > 525600 || s.Attempts < 1 || s.Attempts > 16 {
			return errors.New("invalid schedule or missing deadline")
		}
	}
	seen := map[string]bool{}
	for _, s := range m.Scenarios {
		index := slices.IndexFunc(p.Rules, func(r WorkflowRule) bool { return r.ID == s.Rule })
		if !validWorkflowID(s.ID) || seen[s.ID] || !workTime(s.At) || s.Expected != "allow" && s.Expected != "deny" || s.Facts == nil || len(s.Facts) > 32 || index < 0 {
			return errors.New("invalid scenario, clock, rule or expected outcome")
		}
		if !s.ExpectedPath.validFor(p.Rules[index]) {
			return errors.New("update the expected reason for scenario " + s.ID + " to match its rule")
		}
		if s.Requests != nil {
			if err := m.checkRequests(s); err != nil {
				return err
			}
		}
		seen[s.ID] = true
		for k, v := range s.Facts {
			f, ok := m.fact(k)
			if !ok || !validScenarioValue(f, v) {
				return errors.New("use typed fictional public values and up to 32 items per list in scenarios")
			}
		}
	}
	return nil
}
