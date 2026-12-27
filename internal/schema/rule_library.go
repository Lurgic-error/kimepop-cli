package schema

import (
	"bytes"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
)

// RuleLibrary is source metadata. A service always runs its local workflow
// rules, including when the module that published a version is unavailable.
type RuleLibrary struct {
	Releases []RuleRelease `json:"releases,omitempty"`
	Pins     []RulePin     `json:"pins,omitempty"`
}

type RulePin struct {
	ID      string   `json:"id"`
	Series  string   `json:"series"`
	Version int      `json:"version"`
	Fields  []string `json:"fields"`
}

type RuleRelease struct {
	Series  string           `json:"series"`
	Version int              `json:"version"`
	Rule    WorkflowRule     `json:"rule"`
	Inputs  []PublishedInput `json:"inputs"`
}

type PublishedInput struct {
	Name      string   `json:"name"`
	Type      string   `json:"type"`
	Array     bool     `json:"array,omitempty"`
	Precision int      `json:"precision,omitempty"`
	Scale     int      `json:"scale,omitempty"`
	Values    []string `json:"values,omitempty"`
}

var ruleSeries = regexp.MustCompile(`^[a-f0-9]{32}$`)

func (lib *RuleLibrary) UnmarshalJSON(raw []byte) error {
	type plain RuleLibrary
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode((*plain)(lib)); err != nil {
		return err
	}
	// Write enforcement always belongs to the importing service, even when
	// the released definition was copied from a locally enforced rule.
	var keys struct {
		Releases []struct{ Rule map[string]json.RawMessage }
	}
	if err := json.Unmarshal(raw, &keys); err != nil {
		return err
	}
	for _, entry := range keys.Releases {
		if _, found := entry.Rule["onWrite"]; found {
			return errors.New("keep write checks outside published rules")
		}
	}
	return nil
}

func publishedInputs(c WorkflowCondition, names *[]string) {
	if c.Not != nil {
		publishedInputs(*c.Not, names)
		return
	}
	for _, child := range c.All {
		publishedInputs(child, names)
	}
	for _, child := range c.Any {
		publishedInputs(child, names)
	}
	for _, key := range []string{c.Field, c.CompareField, c.WithField} {
		if key != "" && !slices.Contains(*names, key) {
			*names = append(*names, key)
		}
	}
}

func (m Module) validateRuleLibrary() error {
	lib := m.RuleLibrary
	if lib == nil {
		return nil
	}
	if m.IAM || m.Domain == "iam" || len(lib.Releases)+len(lib.Pins) == 0 ||
		lib.Releases != nil && len(lib.Releases) == 0 || lib.Pins != nil && len(lib.Pins) == 0 ||
		len(lib.Releases) > 32 || len(lib.Pins) > 32 {
		return errors.New("use up to 32 released versions and 32 pins in a business module")
	}
	versions, ids := map[string]int{}, map[string]string{}
	for _, release := range lib.Releases {
		r := release.Rule
		if !ruleSeries.MatchString(release.Series) || release.Version != versions[release.Series]+1 ||
			ids[r.ID] != "" && ids[r.ID] != release.Series || release.Version > 1 && ids[r.ID] != release.Series ||
			r.OnWrite || len(release.Inputs) == 0 || len(release.Inputs) > 32 {
			return errors.New("keep the published rule version history in sequence")
		}
		// Validate one definition at a time with the normal condition, date,
		// decision-table and protected-field checks, without replaying guards.
		definition := m
		definition.RuleLibrary = nil
		definition.WorkflowPolicy = &WorkflowPolicy{Version: 1, Rules: []WorkflowRule{r}}
		if err := definition.ValidateWorkflow(); err != nil {
			return err
		}
		var names []string
		publishedInputs(r.Condition, &names)
		if len(names) != len(release.Inputs) {
			return errors.New("supply every published field once")
		}
		for index, key := range names {
			f, ok := m.fact(key)
			input := release.Inputs[index]
			if !ok || f.Computed != nil || key != input.Name || f.Type != input.Type || f.Array != input.Array ||
				f.Precision != input.Precision || f.Scale != input.Scale || !slices.Equal(f.Values, input.Values) {
				return errors.New("a published rule needs its original public fields and types")
			}
		}
		versions[release.Series], ids[r.ID] = release.Version, release.Series
	}
	pinned := map[string]bool{}
	for _, pin := range lib.Pins {
		if !ruleSeries.MatchString(pin.Series) || pin.Version < 1 || pin.Version > 32 || pinned[pin.ID] ||
			ids[pin.ID] != "" || versions[pin.Series] != 0 || len(pin.Fields) == 0 || len(pin.Fields) > 32 ||
			m.WorkflowPolicy == nil || !slices.ContainsFunc(m.WorkflowPolicy.Rules, func(r WorkflowRule) bool { return r.ID == pin.ID }) {
			return errors.New("choose a distinct local rule and an existing release for each pin")
		}
		for index, key := range pin.Fields {
			f, ok := m.fact(key)
			if !ok || f.Computed != nil || slices.Contains(pin.Fields[:index], key) {
				return errors.New("keep distinct public field mappings or detach the pin")
			}
		}
		pinned[pin.ID] = true
	}
	return nil
}
