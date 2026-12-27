package schema

import (
	"bytes"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"
)

// WorkflowPolicy contains only declarative constraints, never executable
// source. The compiler rejects private or unknown record facts.
type WorkflowPolicy struct {
	FinalStatuses []string          `json:"finalStatuses,omitempty"`
	Version       int               `json:"version"`
	MigrateFrom   *int              `json:"migrateFrom,omitempty"`
	Rules         []WorkflowRule    `json:"rules,omitempty"`
	Guards        []WorkflowGuard   `json:"guards,omitempty"`
	Calendar      *WorkflowCalendar `json:"calendar,omitempty"`
}
type WorkflowCalendar struct {
	Weekdays []int    `json:"weekdays"`
	Holidays []string `json:"holidays,omitempty"`
}
type WorkflowRule struct {
	Match     string            `json:"match,omitempty"`
	Outcomes  []string          `json:"outcomes,omitempty"`
	ID        string            `json:"id"`
	Condition WorkflowCondition `json:"condition"`
	Start     string            `json:"start,omitempty"`
	End       string            `json:"end,omitempty"`
	OnWrite   bool              `json:"onWrite,omitempty"`
}
type WorkflowCondition struct {
	All          []WorkflowCondition `json:"all,omitempty"`
	Any          []WorkflowCondition `json:"any,omitempty"`
	Not          *WorkflowCondition  `json:"not,omitempty"`
	Field        string              `json:"field,omitempty"`
	Op           string              `json:"op,omitempty"`
	Value        string              `json:"value,omitempty"`
	CompareField string              `json:"compareField,omitempty"`
	Calc         string              `json:"calc,omitempty"`
	WithField    string              `json:"withField,omitempty"`
}
type WorkflowReview struct {
	Permission string `json:"permission"`
	Count      int    `json:"count"`
}
type WorkflowGuard struct {
	From              string           `json:"from"`
	To                string           `json:"to"`
	Decision          DecisionKind     `json:"decision,omitempty"`
	AuditEvent        WorkflowEvent    `json:"auditEvent,omitempty"`
	Guidance          string           `json:"guidance,omitempty"`
	Permission        string           `json:"permission,omitempty"`
	UnlessRule        string           `json:"unlessRule,omitempty"`
	ExtraPermission   string           `json:"extraPermission,omitempty"`
	Role              string           `json:"role,omitempty"`
	Rule              string           `json:"rule,omitempty"`
	Required          []string         `json:"required,omitempty"`
	Reason            bool             `json:"reason,omitempty"`
	Independent       bool             `json:"independent,omitempty"`
	Evidence          string           `json:"evidence,omitempty"`
	Signature         string           `json:"signature,omitempty"`
	Reviewers         []WorkflowReview `json:"reviewers,omitempty"`
	Parallel          bool             `json:"parallel,omitempty"`
	ClaimMinutes      ReviewClaimLimit `json:"claimMinutes,omitempty"`
	DelegateMinutes   ReviewClaimLimit `json:"delegateMinutes,omitempty"`
	AfterMinutes      int              `json:"afterMinutes,omitempty"`
	WithinMinutes     int              `json:"withinMinutes,omitempty"`
	Escalation        string           `json:"escalation,omitempty"`
	EscalationMinutes ExtensionLimit   `json:"escalationMinutes,omitempty"`
}

// Only an explicitly selected cap changes historical late-review behavior.
// Do not silently turn a malformed or blank close time into an unlimited one.
type ExtensionLimit int

func (l *ExtensionLimit) UnmarshalJSON(raw []byte) error {
	var minutes int
	if json.Unmarshal(raw, &minutes) != nil || minutes < 1 || minutes > 10080 {
		return errors.New("set a late review extension between 1 and 10080 minutes")
	}
	*l = ExtensionLimit(minutes)
	return nil
}

// Explicitly empty settings must not silently remove a configured check.
// A guard with neither key is a compatible, unconditional legacy guard.
func (g *WorkflowGuard) UnmarshalJSON(data []byte) error {
	type plain WorkflowGuard
	var parsed plain
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&parsed); err != nil {
		return err
	}
	if parsed.ExtraPermission == "" || parsed.UnlessRule == "" {
		var keys struct {
			ExtraPermission json.RawMessage
			UnlessRule      json.RawMessage
		}
		if err := json.Unmarshal(data, &keys); err != nil {
			return err
		}
		if keys.ExtraPermission != nil || keys.UnlessRule != nil {
			return errors.New("incomplete conditional permission")
		}
	}
	*g = WorkflowGuard(parsed)
	return nil
}

func (m Module) HasConditionalPermission() bool {
	if m.WorkflowPolicy != nil {
		for _, g := range m.WorkflowPolicy.Guards {
			if g.ExtraPermission != "" || g.UnlessRule != "" {
				return true
			}
		}
	}
	return false
}

func (m Module) HasDeadlineExtension() bool {
	return m.WorkflowPolicy != nil && slices.ContainsFunc(m.WorkflowPolicy.Guards, func(g WorkflowGuard) bool {
		return g.EscalationMinutes != 0
	})
}

// A named decision narrows a single, explicitly allowed edge. An invalid or
// empty opt-in must never silently reduce it to an ordinary change of status.
type DecisionKind string

func (d DecisionKind) valid() bool {
	switch d {
	case "reject", "resubmit", "withdraw", "cancel", "reopen", "perform", "reportFailure", "compensate", "record":
		return true
	}
	return false
}

func (d *DecisionKind) UnmarshalJSON(raw []byte) error {
	var value string
	if json.Unmarshal(raw, &value) != nil || !DecisionKind(value).valid() {
		return errors.New("choose a supported lifecycle decision")
	}
	*d = DecisionKind(value)
	return nil
}

func (m Module) HasLifecycleDecisions() bool {
	return m.WorkflowPolicy != nil && slices.ContainsFunc(m.WorkflowPolicy.Guards, func(g WorkflowGuard) bool {
		return g.Decision != ""
	})
}

// A label on the existing status event. It cannot select a subscriber or
// change the routing identity of the event.
type WorkflowEvent string

var eventLabel = regexp.MustCompile(`^[a-z][a-z0-9_]{0,30}\.[a-z][a-z0-9_]{0,30}$`)
var reservedEvent = regexp.MustCompile(`^(auth|audit|iam|admin|system|workflow|tenant|service|session|console)\.`)

func (e WorkflowEvent) Valid() bool {
	return eventLabel.MatchString(string(e)) && !reservedEvent.MatchString(string(e))
}

func (e *WorkflowEvent) UnmarshalJSON(raw []byte) error {
	var name string
	if json.Unmarshal(raw, &name) != nil || !WorkflowEvent(name).Valid() {
		return errors.New("use an audit event such as claims.submitted")
	}
	*e = WorkflowEvent(name)
	return nil
}

func (m Module) HasWorkflowEvents() bool {
	return m.WorkflowPolicy != nil && slices.ContainsFunc(m.WorkflowPolicy.Guards, func(g WorkflowGuard) bool {
		return g.AuditEvent != ""
	})
}

// An omitted limit leaves ordinary votes untouched. Invalid input, including
// null or zero, must never silently disable a requested approval boundary.
type ReviewClaimLimit int

func (l *ReviewClaimLimit) UnmarshalJSON(raw []byte) error {
	var n int
	if json.Unmarshal(raw, &n) != nil || n < 1 || n > 1440 {
		return errors.New("reviewer claims require 1 to 1440 minutes")
	}
	*l = ReviewClaimLimit(n)
	return nil
}

func (m Module) HasReviewerClaims() bool {
	return m.WorkflowPolicy != nil && slices.ContainsFunc(m.WorkflowPolicy.Guards, func(g WorkflowGuard) bool {
		return g.ClaimMinutes > 0
	})
}

func (m Module) HasReviewerDelegation() bool {
	return m.WorkflowPolicy != nil && slices.ContainsFunc(m.WorkflowPolicy.Guards, func(g WorkflowGuard) bool {
		return g.DelegateMinutes > 0
	})
}

// ReviewerGrants only publishes the available names. An operator must
// explicitly assign all human and task permissions to independent actors.
func (p *WorkflowPolicy) ReviewerGrants() []string {
	if p == nil {
		return nil
	}
	var names []string
	for _, g := range p.Guards {
		if validDecisionGrant(g.ExtraPermission) && g.UnlessRule != "" {
			names = append(names, g.ExtraPermission)
		}
		if g.ClaimMinutes == 0 && !g.Decision.valid() {
			// A deadline may advertise an ordinary business capability. It
			// cannot publish a role, system grant or reviewer assignment.
			if g.WithinMinutes > 0 && businessEscalation.MatchString(g.Escalation) &&
				!reservedReviewGrant.MatchString(g.Escalation) && !reservedEscalation.MatchString(g.Escalation) {
				names = append(names, g.Escalation)
			}
			continue
		}
		names = append(names, "workflow:human")
		if g.ClaimMinutes > 0 {
			names = append(names, "workflow:assign")
		}
		if p.MigrateFrom != nil {
			names = append(names, "workflow:migrate")
		}
		if g.Role != "" {
			names = append(names, "role:"+g.Role)
		}
		for _, name := range []string{g.Permission, g.Escalation} {
			if name != "" && (g.Decision == "" || validDecisionGrant(name)) {
				names = append(names, name)
			}
		}
		for _, reviewer := range g.Reviewers {
			names = append(names, reviewer.Permission)
		}
	}
	slices.Sort(names)
	return slices.Compact(names)
}

func (p *WorkflowPolicy) UnmarshalJSON(raw []byte) error {
	if len(raw) > 128<<10 {
		return errors.New("workflow policy too large")
	}
	type plain WorkflowPolicy
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	return decoder.Decode((*plain)(p))
}

var (
	businessEscalation  = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,62}:[A-Za-z][A-Za-z0-9_]{0,62}$`)
	reservedEscalation  = regexp.MustCompile(`(?i)^(workflow|purpose|system|tenant|organization|service|hasownproperty|isprototypeof|propertyisenumerable|tostring|tolocalestring|valueof):`)
	reservedReviewGrant = regexp.MustCompile(`(?i)^(users?|roles?|sessions?|auth|iam|admins?|console|constructor|prototype):|^workflow:(assign|human|migrate)$`)
	reservedReviewRole  = regexp.MustCompile(`(?i)^(create|read|readAll|update|archive|restore|delete|changeStatus|export)$`)
	workflowGrant       = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_.-]*(:[a-zA-Z0-9_.-]+)+$`)
	workflowName        = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,62}$`)
	privateFact         = regexp.MustCompile(`(?i)password|credential|token|secret|authorization|privatekey|api[_-]?key|otp|passkey|recoverycodes|mfakey|deliverykey|sessioncookie|^_`)
	workflowAmount      = regexp.MustCompile(`^-?[0-9]{1,38}(\.[0-9]{1,38})?$`)
	workflowTimestamp   = regexp.MustCompile(`^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,3})?Z$`)
)

func validWorkflowID(s string) bool {
	return workflowName.MatchString(s) && !slices.Contains([]string{"constructor", "prototype", "toString", "hasOwnProperty", "valueOf", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString"}, s)
}
func validWorkflowGrant(s string) bool { return len(s) <= 128 && workflowGrant.MatchString(s) }

func validDecisionGrant(name string) bool {
	return businessEscalation.MatchString(name) && !reservedReviewGrant.MatchString(name) && !reservedEscalation.MatchString(name)
}
func workDay(s string) bool {
	_, err := time.Parse(time.DateOnly, s)
	return err == nil && !strings.HasPrefix(s, "0000")
}
func workflowDate(typ string) bool { return typ == "dateOnly" || typ == "date" || typ == "timestamp" }
func workflowQuantity(typ string) bool {
	return typ == "integer" || typ == "number" || typ == "decimal" || typ == "percentage"
}
func (m Module) fact(key string) (Field, bool) {
	f, ok := m.Fields[key]
	if !ok || !f.Public() || f.Parent || f.ReadPermission != "" || f.WritePermission != "" || f.Mask != "" || f.Computed != nil && f.Computed.Virtual || privateFact.MatchString(key) {
		return Field{}, false
	}
	for _, other := range m.Fields {
		for _, alias := range other.Copy {
			if alias == key {
				return Field{}, false
			}
		}
	}
	return f, workflowQuantity(f.Type) || workflowDate(f.Type) || slices.Contains([]string{"string", "text", "uuid", "enum", "boolean"}, f.Type)
}
func validLiteral(typ, s string) bool {
	if len([]rune(s)) > 256 || strings.TrimSpace(s) == "" || strings.IndexFunc(s, func(r rune) bool { return r < 32 }) >= 0 {
		return false
	}
	if workflowQuantity(typ) {
		return workflowAmount.MatchString(s) && (typ != "integer" || !strings.Contains(s, "."))
	}
	if typ == "boolean" {
		return s == "true" || s == "false"
	}
	if typ == "dateOnly" {
		return workDay(s)
	}
	if workflowDate(typ) {
		_, err := time.Parse(time.RFC3339Nano, s)
		return err == nil && workflowTimestamp.MatchString(s) && !strings.HasPrefix(s, "0000")
	}
	return true
}
func (m Module) validCondition(c WorkflowCondition, depth int, count *int) bool {
	*count++
	if *count > 500 || depth > 8 {
		return false
	}
	if c.All != nil || c.Any != nil || c.Not != nil {
		if c.Field != "" || c.Op != "" || c.Calc != "" || c.WithField != "" || c.CompareField != "" || c.Value != "" {
			return false
		}
		if c.Not != nil {
			return c.All == nil && c.Any == nil && m.validCondition(*c.Not, depth+1, count)
		}
		if c.Any != nil && c.All != nil {
			return false
		}
		group := c.All
		if c.Any != nil {
			group = c.Any
		}
		for _, child := range group {
			if !m.validCondition(child, depth+1, count) {
				return false
			}
		}
		return len(group) > 0
	}
	f, ok := m.ruleFact(c.Field)
	if !ok {
		return false
	}
	typ := f.Type
	if c.Op == "present" || c.Op == "missing" || c.Op == "absent" || c.Op == "null" {
		return c.Calc == "" && c.WithField == "" && c.CompareField == "" && c.Value == ""
	}
	switch c.Calc {
	case "count", "sum":
		if !f.Array || c.WithField != "" || c.Calc == "sum" && !workflowQuantity(typ) {
			return false
		}
		if c.Calc == "count" {
			typ = "integer"
		}
	case "add", "subtract", "multiply":
		arg, valid := m.ruleFact(c.WithField)
		if !valid || f.Array || arg.Array || !workflowQuantity(typ) || !workflowQuantity(arg.Type) {
			return false
		}
		if arg.Type != "integer" {
			typ = "decimal"
		}
	case "":
		if f.Array || c.WithField != "" {
			return false
		}
	default:
		return false
	}
	if c.Op == "beforeNow" || c.Op == "afterNow" {
		return workflowDate(typ) && c.Calc == "" && c.CompareField == "" && c.Value == ""
	}
	if c.Op != "eq" && c.Op != "ne" && (!(workflowDate(typ) || workflowQuantity(typ)) || !slices.Contains([]string{"lt", "gt", "lte", "gte"}, c.Op)) {
		return false
	}
	if c.CompareField != "" {
		arg, valid := m.ruleFact(c.CompareField)
		return valid && !arg.Array && c.Value == "" && (arg.Type == typ || workflowQuantity(arg.Type) && workflowQuantity(typ))
	}
	return validLiteral(typ, c.Value)
}

func (m Module) ValidateWorkflow() error {
	p := m.WorkflowPolicy
	if p == nil {
		return nil
	}
	if p.Version < 1 || p.Version > 2147483647 || p.MigrateFrom != nil && (*p.MigrateFrom < 0 || *p.MigrateFrom >= p.Version) || len(p.Guards)+len(p.Rules) == 0 {
		return errors.New("invalid workflow version or empty policy")
	}
	if p.FinalStatuses != nil {
		if err := m.validateCompletion(p.FinalStatuses); err != nil {
			return err
		}
	}
	if c := p.Calendar; c != nil {
		if len(c.Weekdays) == 0 || len(c.Weekdays) > 7 || len(c.Holidays) > 366 {
			return errors.New("invalid working calendar")
		}
		for i, d := range c.Weekdays {
			if d < 1 || d > 7 || slices.Contains(c.Weekdays[:i], d) {
				return errors.New("invalid weekdays")
			}
		}
		for i, d := range c.Holidays {
			if !workDay(d) || slices.Contains(c.Holidays[:i], d) {
				return errors.New("invalid holidays")
			}
		}
	}
	rules, edges := map[string]bool{}, map[string]bool{}
	count := 0
	for _, r := range p.Rules {
		if !validWorkflowID(r.ID) || rules[r.ID] || r.Start != "" && !workDay(r.Start) || r.End != "" && (!workDay(r.End) || r.Start > r.End) || !m.validCondition(r.Condition, 0, &count) {
			return errors.New("invalid workflow rule or protected field")
		}
		if r.Match != "" || r.Outcomes != nil {
			if err := m.validateDecision(r); err != nil {
				return err
			}
		}
		rules[r.ID] = true
	}
	events := map[WorkflowEvent]bool{}
	for _, g := range p.Guards {
		key := g.From + "/" + g.To
		if edges[key] || g.From == g.To || g.From == "archived" || g.To == "archived" || !slices.Contains(m.Statuses, g.From) || !slices.Contains(m.Statuses, g.To) || m.Transitions != nil && !slices.Contains(m.Transitions[g.From], g.To) {
			return errors.New("duplicate or unavailable workflow transition")
		}
		edges[key] = true
		if g.AuditEvent != "" || g.Decision == "record" {
			if !g.AuditEvent.Valid() || g.Decision == "" || events[g.AuditEvent] {
				return errors.New("choose one distinct audit event per named decision")
			}
			events[g.AuditEvent] = true
		}
		if g.Rule != "" && !rules[g.Rule] || g.Permission != "" && !validWorkflowGrant(g.Permission) || g.Role != "" && !validWorkflowID(g.Role) {
			return errors.New("invalid workflow role, permission or rule")
		}
		if g.UnlessRule != "" || g.ExtraPermission != "" {
			index := slices.IndexFunc(p.Rules, func(r WorkflowRule) bool { return r.ID == g.UnlessRule })
			if index < 0 || p.Rules[index].OnWrite || g.UnlessRule == g.Rule || !validDecisionGrant(g.ExtraPermission) || g.ExtraPermission == g.Permission ||
				g.ExtraPermission == g.Escalation || slices.ContainsFunc(g.Reviewers, func(r WorkflowReview) bool { return r.Permission == g.ExtraPermission }) {
				return errors.New("choose a separate conditional permission and a transition rule")
			}
		}
		if g.ExtraPermission == "" && g.Rule == "" && g.Permission == "" && g.Role == "" && !g.Reason && !g.Independent && len(g.Required)+len(g.Reviewers) == 0 && g.Evidence == "" && g.Signature == "" && g.WithinMinutes == 0 && g.AfterMinutes == 0 {
			return errors.New("empty workflow guard")
		}
		for i, field := range g.Required {
			if _, ok := m.fact(field); !ok || slices.Contains(g.Required[:i], field) {
				return errors.New("invalid required field")
			}
		}
		if g.Signature != "" && g.Evidence == g.Signature {
			return errors.New("keep evidence and sign-off separate")
		}
		if g.Guidance != "" && (g.Decision == "" || len([]rune(g.Guidance)) > 180 || strings.TrimSpace(g.Guidance) != g.Guidance ||
			strings.ContainsAny(g.Guidance, "\r\n\t") || strings.IndexFunc(g.Guidance, func(r rune) bool { return r < 32 || r == 127 }) >= 0) {
			return errors.New("use one line of public decision guidance, at most 180 characters")
		}
		if g.Decision != "" {
			creator := g.Decision == "resubmit" || g.Decision == "withdraw"
			if !g.Decision.valid() || m.Transitions == nil || !validDecisionGrant(g.Permission) || !g.Reason ||
				(g.Escalation != "" && !validDecisionGrant(g.Escalation)) || g.Independent == creator ||
				reservedReviewRole.MatchString(g.Role) || g.Reviewers != nil || g.ClaimMinutes != 0 || g.Parallel ||
				!slices.Contains(m.Actions, "find") || !slices.Contains(m.Actions, "changeStatus") {
				return errors.New("a decision needs an explicit edge, read and status access, a business permission and a reason. Withdrawal and resubmission are creator-only. Other decisions require independence")
			}
			for _, a := range m.CustomActions {
				if slices.Contains(a.To, g.To) {
					return errors.New("use only the status endpoint for decisions")
				}
			}
		}
		for _, name := range []string{g.Evidence, g.Signature} {
			f, ok := m.fact(name)
			if name != "" && (!ok || f.Array || f.Type != "string" && f.Type != "uuid") {
				return errors.New("invalid evidence or sign-off reference")
			}
		}
		if g.AfterMinutes < 0 || g.AfterMinutes > 527040 || g.WithinMinutes < 0 || g.WithinMinutes > 527040 ||
			g.WithinMinutes > 0 && g.WithinMinutes <= g.AfterMinutes || g.Escalation != "" && (g.WithinMinutes <= 0 || !validWorkflowGrant(g.Escalation)) {
			return errors.New("invalid workflow deadline or wait")
		}
		if g.EscalationMinutes != 0 && (g.EscalationMinutes < 1 || g.EscalationMinutes > 10080 ||
			g.WithinMinutes < 1 || g.WithinMinutes+int(g.EscalationMinutes) > 527040 || !validDecisionGrant(g.Escalation)) {
			return errors.New("a deadline extension requires a scoped late review permission and a finite limit")
		}
		if g.DelegateMinutes < 0 || g.DelegateMinutes > 0 && g.DelegateMinutes > g.ClaimMinutes {
			return errors.New("choose a delegation window between one minute and the assigned review window")
		}
		if g.ClaimMinutes != 0 && reservedReviewRole.MatchString(g.Role) {
			return errors.New("choose a reviewer role such as finance instead of an IAM operation")
		}
		if g.ClaimMinutes != 0 && (g.ClaimMinutes < 1 || g.ClaimMinutes > 1440 || g.Parallel || len(g.Reviewers) == 0 ||
			!slices.Contains(m.Actions, "find") || reservedReviewGrant.MatchString(g.Permission) || reservedReviewGrant.MatchString(g.Escalation) ||
			slices.ContainsFunc(g.Reviewers, func(r WorkflowReview) bool { return reservedReviewGrant.MatchString(r.Permission) })) {
			return errors.New("reviewer claims require a sequential review, a read endpoint and distinct coordination authority")
		}
		if g.Reviewers != nil || g.Parallel {
			groups := map[string]bool{}
			sum := 0
			for _, r := range g.Reviewers {
				if !validWorkflowGrant(r.Permission) || groups[r.Permission] || r.Count < 1 || r.Count > 100 {
					return errors.New("invalid reviewer or vote count")
				}
				groups[r.Permission] = true
				sum += r.Count
			}
			if sum < 1 || sum > 100 || !slices.Contains(m.Actions, "changeStatus") {
				return errors.New("review requires a status endpoint and 1 to 100 votes")
			}
			for _, a := range m.CustomActions {
				if slices.Contains(a.To, g.To) {
					return errors.New("use the status endpoint for reviews")
				}
			}
		}
	}
	return m.validateRecovery()
}

func (m Module) HasCompensation() bool {
	return m.WorkflowPolicy != nil && slices.ContainsFunc(m.WorkflowPolicy.Guards, func(g WorkflowGuard) bool {
		return g.Decision == "perform" || g.Decision == "reportFailure" || g.Decision == "compensate"
	})
}

// Recovery closes a single explicit loop. No other path can create the
// failed state or turn it back into a different successful record.
func (m Module) validateRecovery() error {
	if !m.HasCompensation() {
		return nil
	}
	var do, report, undo WorkflowGuard
	var count int
	for _, g := range m.WorkflowPolicy.Guards {
		switch g.Decision {
		case "perform":
			do = g
		case "reportFailure":
			report = g
		case "compensate":
			undo = g
		default:
			continue
		}
		count++
	}
	initial := m.InitialStatus
	if initial == "" && len(m.Statuses) > 0 {
		initial = m.Statuses[0]
	}
	if count != 3 || do.From == "" || report.From == "" || undo.From == "" ||
		do.To != report.From || report.To != undo.From || undo.To != do.From ||
		do.Permission == report.Permission || do.Permission == undo.Permission || report.Permission == undo.Permission {
		return errors.New("use one complete compensation path with three distinct business permissions")
	}
	if initial == do.To || initial == report.To || len(m.Transitions[report.To]) != 1 || slices.Contains(m.Transitions[do.To], do.From) {
		return errors.New("only compensation may return failed work to its starting status")
	}
	for source, targets := range m.Transitions {
		if source != do.From && slices.Contains(targets, do.To) || source != report.From && slices.Contains(targets, report.To) {
			return errors.New("keep the performed and failed statuses exclusive to the compensation path")
		}
	}
	for _, f := range m.Fields {
		if n := f.Numbering; n != nil && (n.ReserveUntil != "" || n.VoidOn != "") {
			return errors.New("keep number reservations separate from a compensation workflow")
		}
	}
	if m.Release != nil {
		return errors.New("keep document release separate from a compensation workflow")
	}
	return nil
}

// RequireWorkflow binds a generated, guarded module to a compatible runtime.
// Older cores silently ignore unknown JSON properties. Referencing this
// function makes that combination fail to build until the core is upgraded.
func RequireWorkflow(m Module) Module {
	if m.WorkflowPolicy == nil {
		panic("missing generated workflow policy")
	}
	if err := m.ValidateWorkflow(); err != nil {
		panic(err)
	}
	return m
}
