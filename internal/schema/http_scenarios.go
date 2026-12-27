package schema

import (
	"bytes"
	"encoding/json"
	"errors"
	"slices"
)

// Requests are test-only. The module owns the routes, identities are
// fictional, and no address, credential or executable input is configurable.
type ScenarioRequests []ScenarioRequest
type ScenarioRequest struct {
	Command string `json:"command"`
	Actor   string `json:"actor"`
	Code    int    `json:"code"`
	Status  string `json:"status"`
}

func (r *ScenarioRequests) UnmarshalJSON(raw []byte) error {
	var values []ScenarioRequest
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&values); err != nil || len(values) == 0 || len(values) > 16 {
		return errors.New("specify 1 to 16 HTTP checks")
	}
	*r = values
	return nil
}
func (m Module) HasHTTPScenarios() bool {
	return slices.ContainsFunc(m.Scenarios, func(s RuleScenario) bool { return s.Requests != nil })
}
func (m Module) checkRequests(s RuleScenario) error {
	if m.Enterprise || len(s.Requests) < 1 || len(s.Requests) > 16 || !slices.ContainsFunc(m.Routes, func(r Route) bool { return !r.Bulk && r.Action == "create" && r.Method == "POST" }) {
		return errors.New("HTTP checks require a create route and 1 to 16 commands")
	}
	for key := range s.Facts {
		if m.Fields[key].Computed != nil {
			return errors.New("use writable facts for the HTTP create request")
		}
	}
	for _, step := range s.Requests {
		a, ok := m.CustomActions[step.Command]
		if !ok || a.Method != "PATCH" || a.Async || a.Builtin != "" || a.Target != "" && a.Target != "record" || len(a.Input) != 0 || len(a.To) != 1 ||
			m.Release != nil && a.To[0] == m.Release.Granted ||
			!slices.ContainsFunc(m.Routes, func(r Route) bool { return !r.Bulk && r.Method == "PATCH" && r.Action == step.Command }) ||
			!slices.Contains([]string{"creator", "reviewer", "anonymous", "unassigned"}, step.Actor) ||
			!slices.Contains([]int{200, 400, 401, 403, 404, 409, 412, 422, 428}, step.Code) || !slices.Contains(m.Statuses, step.Status) {
			return errors.New("invalid HTTP command, actor, expected result or stored status in " + s.ID)
		}
	}
	return nil
}
