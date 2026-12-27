package scaffold

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

var scopedPermission = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_.-]*(:[a-zA-Z0-9_.-]+)+$`)

// The CLI flags and design file must generate the same status actions.
func enablePublication(s *schema.Spec) error {
	if len(s.Statuses) == 0 {
		s.Statuses = []string{"draft", "published", "archived"}
	}
	if s.Statuses[0] != "draft" || s.InitialStatus != "" && s.InitialStatus != "draft" {
		return errors.New("--publication requires draft as the initial status")
	}
	if !slices.Contains(s.Statuses, "published") {
		return errors.New("--publication requires the published status")
	}
	if s.CustomActions == nil {
		s.CustomActions = map[string]schema.Action{}
	}
	for _, name := range []string{"publish", "unpublish"} {
		if _, exists := s.CustomActions[name]; exists {
			return errors.New("publication conflicts with an existing action")
		}
	}
	s.InitialStatus, s.LockPublished = "draft", true
	s.CustomActions["publish"] = schema.Action{From: schema.Strings{"draft"}, To: schema.Strings{"published"}, Event: "PUBLISHED"}
	s.CustomActions["unpublish"] = schema.Action{From: schema.Strings{"published"}, To: schema.Strings{"draft"}, Event: "UNPUBLISHED"}
	return nil
}

// Explicit option set shared with the browser. The normal project compiler
// checks field references, index conflicts, action names and transition rules.
func applyModuleOptions(s *schema.Spec, raw string) error {
	var options struct {
		ExistingTable  *schema.ExistingTable      `json:"existingTable"`
		ContextPolicy  *schema.ContextPolicy      `json:"contextPolicy"`
		Scenarios      []schema.RuleScenario      `json:"scenarios"`
		RuleLibrary    *schema.RuleLibrary        `json:"ruleLibrary"`
		RecordScope    string                     `json:"recordScope"`
		SoftDelete     json.RawMessage            `json:"softDelete"`
		Files          json.RawMessage            `json:"files"`
		Publication    json.RawMessage            `json:"publication"`
		Unarchive      json.RawMessage            `json:"unarchive"`
		ExportFields   json.RawMessage            `json:"exportFields"`
		Release        *schema.FileRelease        `json:"release"`
		Schedule       *schema.DeadlineSchedule   `json:"schedule"`
		Portal         *schema.Portal             `json:"portal"`
		Relations      map[string]schema.Relation `json:"relations"`
		QueryPolicy    *schema.QueryPolicy        `json:"queryPolicy"`
		Storage        string                     `json:"storage"`
		AuditTrail     bool                       `json:"auditTrail"`
		InitialStatus  string                     `json:"initialStatus"`
		Transitions    map[string][]string        `json:"transitions"`
		WorkflowPolicy *schema.WorkflowPolicy     `json:"workflowPolicy"`
		BasePath       string                     `json:"basePath"`
		Actions        json.RawMessage            `json:"actions"`
		Bulk           json.RawMessage            `json:"bulk"`
		Permissions    map[string]string          `json:"permissions"`
		Computed       map[string]schema.Formula  `json:"computed"`
		Indexes        []schema.Index             `json:"indexes"`
		CustomActions  map[string]struct {
			ReplaySeconds int                      `json:"replaySeconds"`
			Builtin       string                   `json:"builtin"`
			Projection    *schema.RecordProjection `json:"projection"`
			Target        string                   `json:"target"`
			Input         map[string]struct {
				Type     string   `json:"type"`
				Values   []string `json:"values"`
				Required bool     `json:"required"`
			} `json:"input"`
			Set        map[string]any `json:"set"`
			Method     string         `json:"method"`
			Path       string         `json:"path"`
			From       []string       `json:"from"`
			To         []string       `json:"to"`
			Permission string         `json:"permission"`
			Event      string         `json:"event"`
		} `json:"customActions"`

		IdempotencySeconds json.RawMessage `json:"idempotencySeconds"`
	}
	dec := json.NewDecoder(bytes.NewBufferString(raw))
	dec.DisallowUnknownFields()
	if len(raw) > 32768 || dec.Decode(&options) != nil || dec.Decode(new(any)) != io.EOF || len(s.Indexes)+len(options.Indexes) > 32 || len(options.CustomActions) > 32 {
		return errors.New("invalid module options")
	}
	// Omitted options select the normal routes. Explicit null must not silently
	// become that default when restoring a restricted module.
	var actions []string
	var bulk *bool
	if options.Bulk != nil && (json.Unmarshal(options.Bulk, &bulk) != nil || bulk == nil) {
		return errors.New("invalid bulk option")
	}
	if options.Actions != nil && (json.Unmarshal(options.Actions, &actions) != nil || actions == nil ||
		len(actions) == 0 && (bulk == nil || *bulk)) {
		return errors.New("choose supported actions or disable bulk operations as well")
	}
	if options.BasePath != "" && (!segmentRE.MatchString(options.BasePath) || len(options.BasePath) > 63 || slices.Contains([]string{"lookup", "bulk", "status", "archive", "restore"}, options.BasePath)) {
		return errors.New("invalid module path")
	}
	for op, p := range options.Permissions {
		if !slices.Contains([]string{"read", "create", "update", "archive", "restore", "delete", "changeStatus"}, op) || !scopedPermission.MatchString(p) || len(p) > 128 {
			return errors.New("invalid permission override")
		}
	}
	for name, formula := range options.Computed {
		f, ok := s.Fields[name]
		if !ok || f.Parent || f.Internal || f.InputOnly || f.Protected() || formula.Virtual {
			return errors.New("invalid computed target")
		}
		f.Computed = &formula
		s.Fields[name] = f
	}
	for k, a := range options.CustomActions {
		if a.Builtin != "" || a.Target != "" || a.Projection != nil {
			if a.ReplaySeconds != 0 || a.Builtin == "" || !scopedPermission.MatchString(a.Permission) || len(a.Permission) > 128 || len(a.From)+len(a.To) > 0 || a.Set != nil || a.Input != nil {
				return errors.New("invalid built-in action")
			}
			if s.CustomActions == nil {
				s.CustomActions = map[string]schema.Action{}
			}
			s.CustomActions[k] = schema.Action{Projection: a.Projection, Builtin: a.Builtin, Target: a.Target, Method: a.Method, Path: a.Path, Event: a.Event, Permission: a.Permission}
			continue
		}
		if !scopedPermission.MatchString(a.Permission) || len(a.Permission) > 128 || len(a.To) > 1 || len(a.To) == 0 && len(a.Set) == 0 || len(a.To) == 1 && (len(a.From) == 0 || a.To[0] == "archived" || slices.Contains(a.From, a.To[0])) || slices.Contains(a.From, "archived") || len(a.Set) > 16 {
			return errors.New("invalid record action")
		}
		inputs := make(map[string]schema.Field)
		for target, value := range a.Set {
			field, ok := s.Fields[target]
			if !ok || field.Locked() || !field.Public() || field.Array || field.Computed != nil || len(field.MutableWhen)+len(field.RequiredWhen)+len(field.VisibleWhen) > 0 ||
				!slices.Contains([]string{"string", "text", "enum", "number", "integer", "boolean", "date", "dateOnly", "timestamp", "email", "phone", "url", "uuid"}, field.Type) {
				return errors.New("action target must be a writable scalar")
			}
			switch v := value.(type) {
			case string:
				if v == "now" && field.Type == "date" {
					continue
				}
				name, hasInput := strings.CutPrefix(v, "input.")
				input, known := a.Input[name]
				if !hasInput || !known || !input.Required || input.Type != field.Type || len(name) > 63 || slices.Contains([]string{"actor", "id", "status", "metadata", "version", "prototype", "constructor"}, name) {
					return errors.New("invalid required action input")
				}
				if input.Type == "enum" && !slices.Equal(input.Values, field.Values) || input.Type != "enum" && input.Values != nil {
					return errors.New("input must match the declared enum values")
				}
				inputs[name] = schema.Field{Type: input.Type, Required: true, Values: input.Values}
			case map[string]any:
				literal, ok := v["literal"].(string)
				if field.Type != "enum" || len(v) != 1 || !ok || !slices.Contains(field.Values, literal) {
					return errors.New("choose a declared enum value")
				}
			case bool:
				if field.Type != "boolean" {
					return errors.New("invalid boolean assignment")
				}
			case float64:
				if (field.Type != "integer" && field.Type != "number") || !validOptionNumber(v, field.Type) {
					return errors.New("invalid number assignment")
				}
			default:
				return errors.New("unsupported assignment")
			}
		}
		if len(inputs) != len(a.Input) {
			return errors.New("unbound action input")
		}
		if s.CustomActions == nil {
			s.CustomActions = map[string]schema.Action{}
		}
		s.CustomActions[k] = schema.Action{ReplaySeconds: a.ReplaySeconds, Input: inputs, Set: a.Set, Method: a.Method, Path: a.Path, From: a.From, To: a.To, Event: a.Event, Permission: a.Permission}
	}
	if options.InitialStatus != "" {
		s.InitialStatus = options.InitialStatus
	}
	if raw := options.IdempotencySeconds; raw != nil {
		var seconds int
		if json.Unmarshal(raw, &seconds) != nil || seconds < 1 || seconds > 2592000 {
			return errors.New("idempotencySeconds must be a whole number from 1 to 2592000")
		}
		s.IdempotencySeconds = seconds
	}
	s.AuditTrail = options.AuditTrail
	s.BasePath = options.BasePath
	s.Actions = actions
	s.Bulk = bulk
	s.Permissions = options.Permissions
	// A junction already owns its unique pair. Additional options must never
	// replace it, even when the caller only configured an unrelated behavior.
	s.Indexes = append(s.Indexes, options.Indexes...)
	s.Transitions = options.Transitions
	if options.Storage != "" && options.Storage != "relational" {
		return errors.New("invalid storage choice")
	}
	s.ExistingTable = options.ExistingTable
	s.Storage = options.Storage
	s.Relations = options.Relations
	s.QueryPolicy = options.QueryPolicy
	s.Portal = options.Portal
	s.Scenarios = options.Scenarios
	s.RuleLibrary = options.RuleLibrary
	if options.RecordScope != "" && options.RecordScope != "creator" && options.RecordScope != "assigned" && options.RecordScope != "register" {
		return errors.New("invalid record scope")
	}
	s.RecordScope = options.RecordScope
	if options.SoftDelete != nil {
		if string(options.SoftDelete) != "true" {
			return errors.New("set softDelete to true or omit it")
		}
		s.SoftDelete = true
	}
	s.ContextPolicy = options.ContextPolicy
	if s.ContextPolicy != nil {
		for name, grant := range s.ContextPolicy.Fields {
			f, ok := s.Fields[name]
			if !ok || !f.Public() {
				return errors.New("choose an unprotected field for field access")
			}
			f.Classification = "restricted"
			f.ReadPermission = grant.Read
			f.WritePermission = grant.Write
			f.Mask = grant.Mask
			s.Fields[name] = f
		}
	}
	s.Release = options.Release
	s.Schedule = options.Schedule
	s.WorkflowPolicy = options.WorkflowPolicy
	if options.Files != nil {
		if s.Files || string(options.Files) != "true" {
			return errors.New("enable files once with true")
		}
		s.Files = true
	}
	if options.Unarchive != nil {
		if s.Unarchive || string(options.Unarchive) != "true" {
			return errors.New("enable unarchive once with true")
		}
		s.Unarchive = true
	}
	if options.Publication != nil {
		if string(options.Publication) != "true" || len(s.CustomActions) > 30 {
			return errors.New("enable publication with true and leave room for both actions")
		}
		if err := enablePublication(s); err != nil {
			return err
		}
	}
	if options.ExportFields != nil {
		var columns []string
		if len(s.ExportFields) != 0 || json.Unmarshal(options.ExportFields, &columns) != nil || len(columns) == 0 {
			return errors.New("provide one nonempty export field list")
		}
		for i, name := range columns {
			f, ok := s.Fields[name]
			if !ok || !canExport(f) || f.ManagedFile() || f.Parent || f.ReadPermission != "" || f.WritePermission != "" || f.Mask != "" ||
				f.Computed != nil && f.Computed.Virtual || slices.Contains(columns[:i], name) {
				return errors.New("choose distinct public scalar export fields")
			}
		}
		s.ExportFields = columns
	}
	return validateNumberPaths(s)
}

// The general status endpoint cannot enter an action-owned destination.
// Voiding a number is final. Never count a path through void as issuance.
func validateNumberPaths(s *schema.Spec) error {
	if len(s.Statuses) == 0 {
		return nil
	}
	initial := s.InitialStatus
	if initial == "" {
		initial = s.Statuses[0]
	}
	generic := s.Actions == nil || slices.Contains(s.Actions, "changeStatus")
	owners := map[string]map[string]bool{}
	for _, a := range s.CustomActions {
		for _, to := range a.To {
			if owners[to] == nil {
				owners[to] = map[string]bool{}
			}
			for _, from := range a.From {
				owners[to][from] = true
			}
		}
	}
	reachable := func(target, stop string) bool {
		if target == "" {
			return true
		}
		seen := map[string]bool{initial: true}
		queue := []string{initial}
		for len(queue) > 0 {
			from := queue[0]
			queue = queue[1:]
			if from == stop || from == "archived" {
				continue
			}
			next := s.Statuses
			if s.Transitions != nil {
				next = s.Transitions[from]
			}
			for _, to := range next {
				if seen[to] || !(owners[to][from] || owners[to] == nil && generic) {
					continue
				}
				seen[to] = true
				queue = append(queue, to)
			}
		}
		return seen[target]
	}
	for _, field := range s.Fields {
		if n := field.Numbering; n != nil && (!reachable(n.ReserveUntil, n.VoidOn) || !reachable(n.VoidOn, "")) {
			return errors.New("numbering requires reachable issue and void statuses through active endpoints")
		}
	}
	return nil
}
