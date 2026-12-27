package scaffold

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/addons/geo"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

var (
	moduleRE  = regexp.MustCompile("^[A-Za-z][A-Za-z0-9]*(/[A-Za-z][A-Za-z0-9]*)*$")
	actionRE  = regexp.MustCompile("^[a-z][a-zA-Z0-9]*$")
	segmentRE = regexp.MustCompile("^[a-z0-9]+(-[a-z0-9]+)*$")
	eventRE   = regexp.MustCompile("^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$")
	bulkRE    = regexp.MustCompile("^bulk[A-Z]")
)

func compileActions(m *schema.Module, record string, add func(string, string, string, string, string, bool), checkStatus func(string) error) error {
	events := strings.Fields("CREATED UPDATED ARCHIVED RESTORED STATUS_CHANGED DELETED BULK_CREATED BULK_UPDATED BULK_ARCHIVED BULK_RESTORED BULK_DELETED COPIES_SYNCED")
	_, many, _ := names(m.Name, m.Singular, m.Plural)
	one := strings.ToUpper(m.Entity[:1]) + m.Entity[1:]
	plural := camel(words(many))
	plural = strings.ToUpper(plural[:1]) + plural[1:]
	names := map[string]bool{"find" + one: true, "list" + plural: true, "lookup" + plural: true, "change" + one + "Status": true}
	for _, op := range strings.Fields("create update archive restore delete") {
		names[op+one] = true
		names[op+plural] = true
	}
	eventOwner := map[string]string{}
	routeOwner := map[string]string{}
	for _, k := range slices.Sorted(maps.Keys(m.CustomActions)) {
		a := m.CustomActions[k]
		if a.Boundary != nil && a.Builtin != "contains" {
			return fmt.Errorf("%s: boundary requires a containment query", k)
		}
		if a.Projection != nil && a.Builtin != "records" {
			return fmt.Errorf("%s: projection requires a built-in record query", k)
		}
		if a.Builtin != "" {
			if !scopedPermission.MatchString(a.Permission) || len(a.Permission) > 128 || m.IAM || a.Input != nil || a.Set != nil || len(a.Uses)+len(a.To)+len(a.From)+len(a.Output) > 0 || a.Transaction != nil || a.Async || a.ConsentNotice != "" {
				return fmt.Errorf("%s: invalid built-in action options", k)
			}
			switch {
			case a.Builtin == "contains" && a.Target == "query" && a.Method == "GET":
				if len(a.Boundary) < 4 || len(a.Boundary) > 512 {
					return fmt.Errorf("%s: choose one closed ring of 4–512 positions", k)
				}
				var ring []geo.Point
				for _, point := range a.Boundary {
					if len(point) != 2 {
						return fmt.Errorf("%s: expected longitude and latitude", k)
					}
					ring = append(ring, geo.Point{point[0], point[1]})
				}
				var register geo.Register
				if err := register.Boundary(k, "", k, ring); err != nil {
					return fmt.Errorf("%s: invalid ring", k)
				}
				west, east, south, north := -180., 180., -90., 90.
				a.Input = map[string]schema.Field{"longitude": {Type: "number", Required: true, Min: &west, Max: &east}, "latitude": {Type: "number", Required: true, Min: &south, Max: &north}}
			case a.Builtin == "records" && a.Target == "query" && a.Method == "GET":
				input, err := projectionInput(m, a.Projection)
				if err != nil {
					return fmt.Errorf("%s: %w", k, err)
				}
				a.Input = input
			case a.Builtin == "workflow" && a.Target == "query" && a.Method == "GET" && len(m.Statuses) > 0:
			case a.Builtin == "transitions" && a.Target == "query" && a.Method == "GET" && len(m.Statuses) > 0:
				a.Input = map[string]schema.Field{"stage": {Type: "enum", Required: true, Values: slices.Clone(m.Statuses)}}
			case a.Builtin == "publish" && a.Target == "collection" && a.Method == "POST":
				limit := 180
				a.Input = map[string]schema.Field{"reason": {Type: "string", Required: true, MaxLength: &limit}}
			default:
				return fmt.Errorf("%s: unsupported built-in action", k)
			}
		}
		if a.Permission != "" && strings.TrimSpace(a.Permission) == "" {
			return fmt.Errorf("empty permission for %s", k)
		}
		if a.Target == "" {
			a.Target = "record"
		}
		if a.ReplaySeconds != 0 && (a.ReplaySeconds < 1 || a.ReplaySeconds > 86400 || m.IAM || a.Async || a.Target != "record" || a.Builtin != "" || a.ConsentNotice != "" || a.Transaction != nil && !*a.Transaction || len(a.To)+len(a.Set) == 0 || m.RequiredDelegation(k) != nil) {
			return fmt.Errorf("%s: use 1–86400 seconds for a transactional non-delegated record command", k)
		}
		if a.ConsentNotice != "" && (a.Target != "record" || m.PrivacySubject == "" || !schema.ValidNotice(a.ConsentNotice)) {
			return fmt.Errorf("consentNotice requires a valid notice code and a record with privacySubject")
		}
		if len(a.Output) > 0 && a.Target == "record" || a.Async && (a.Target != "collection" || a.Output["operationId"].Type != "string" || !a.Output["operationId"].Required) {
			return fmt.Errorf("invalid response for %s", k)
		}
		for name, f := range a.Output {
			if !f.Public() || fieldCheck(name, m.ID, f) != nil {
				return fmt.Errorf("invalid response field %s", name)
			}
		}
		if a.Path == "" {
			a.Path = strings.Join(words(k), "-")
		}
		if a.Name == "" {
			a.Name = k + one
		}
		switch {
		case !actionRE.MatchString(k):
			return fmt.Errorf("action name %q must be camelCase", k)
		case bulkRE.MatchString(k):
			return fmt.Errorf(`%q is reserved: action names starting with "bulk" belong to bulk operations`, k)
		case slices.Contains(standard, k) || k == "read" || k == "lookup":
			return fmt.Errorf("%q is a standard action", k)
		case !actionRE.MatchString(a.Name):
			return fmt.Errorf("action key %q must be camelCase", a.Name)
		case names[a.Name]:
			return fmt.Errorf("customActions.%s: key %q collides with another action", k, a.Name)
		case !segmentRE.MatchString(a.Path):
			return fmt.Errorf("customActions.%s: path %q must be one kebab-case segment", k, a.Path)
		case slices.Contains(strings.Fields("bulk status archive restore lookup"), a.Path):
			return fmt.Errorf("customActions.%s: path %q is reserved", k, a.Path)
		}
		names[a.Name] = true
		method, perm, suffix := "PATCH", k, record+"/"+a.Path
		if a.Target != "record" {
			if a.Target == "query" && (len(a.From)+len(a.To) > 0 || a.Set != nil || a.Transaction != nil) {
				return fmt.Errorf("customActions.%s: from, to, set and transaction are not allowed on a query", k)
			}
			if a.Set != nil {
				return fmt.Errorf("customActions.%s: set is only allowed on record actions", k)
			}
			if len(a.From)+len(a.To) > 0 {
				return fmt.Errorf("customActions.%s: from and to require a record action", k)
			}
			suffix = "/" + a.Path
			switch a.Target {
			case "query":
				method = "GET"
				perm = "read"
				if a.Event != "" {
					return fmt.Errorf("%s: a query publishes no event", k)
				}
			case "collection":
				method = "POST"
			default:
				return fmt.Errorf("%s: invalid target", k)
			}
		}
		if a.Method == "" {
			a.Method = method
		}
		a.Method = strings.ToUpper(a.Method)
		if a.Target == "query" {
			if a.Method != "GET" {
				return fmt.Errorf("%s: a query is always GET", k)
			}
		} else {
			switch {
			case a.Method != "POST" && a.Method != "PATCH":
				return fmt.Errorf("customActions.%s: method must be POST or PATCH", k)
			case a.Event == "":
				return fmt.Errorf("customActions.%s needs an event", k)
			case !eventRE.MatchString(a.Event):
				return fmt.Errorf("customActions.%s: event %q must be UPPER_SNAKE_CASE", k, a.Event)
			case slices.Contains(events, a.Event):
				return fmt.Errorf("customActions.%s: event %q collides with a standard event", k, a.Event)
			case eventOwner[a.Event] != "":
				return fmt.Errorf("event %q is used by both %q and %q", a.Event, eventOwner[a.Event], k)
			}
			eventOwner[a.Event] = k
		}
		route := a.Method + " " + strings.Replace(suffix, record, "/:id", 1)
		if first := routeOwner[route]; first != "" {
			return fmt.Errorf("customActions: %q and %q both use %s", first, k, route)
		}
		routeOwner[route] = k
		for i, v := range a.Uses {
			if v == m.Key {
				return fmt.Errorf("customActions.%s: uses cannot name the module itself", k)
			}
			if !moduleRE.MatchString(v) || slices.Contains(a.Uses[:i], v) {
				return fmt.Errorf("%s: invalid dependency %s", k, v)
			}
		}
		for i, v := range slices.Concat(a.From, a.To) {
			if len(m.Statuses) == 0 {
				return fmt.Errorf("customActions.%s: from/to require statuses", k)
			}
			if err := checkStatus(v); err != nil {
				option := "from"
				if i >= len(a.From) {
					option = "to"
				}
				return fmt.Errorf("customActions.%s: %s names %q, which is not in statuses", k, option, v)
			}
			if v == "archived" && slices.Contains(m.Actions, "archive") {
				if i < len(a.From) {
					return fmt.Errorf(`customActions.%s: archived records are excluded from lookups; "archived" cannot be a from status`, k)
				}
				return fmt.Errorf(`customActions.%s: "archived" is set by the archive endpoint; an action cannot move a record to it`, k)
			}
		}
		for _, to := range a.To {
			for _, from := range a.From {
				if from != to && m.Transitions != nil && !slices.Contains(m.Transitions[from], to) {
					return fmt.Errorf("%s: transitions do not allow %s -> %s", k, from, to)
				}
			}
			if !slices.Contains(m.ManagedStatuses, to) {
				m.ManagedStatuses = append(m.ManagedStatuses, to)
			}
		}
		if err := validateAssignments(m, k, a); err != nil {
			return err
		}
		m.CustomActions[k] = a
		add(k, a.Method, suffix, perm, a.Event, false)
		if a.Permission != "" {
			m.Routes[len(m.Routes)-1].Permission = a.Permission
		}
	}
	return nil
}

func validateAssignments(m *schema.Module, k string, a schema.Action) error {
	for _, name := range slices.Sorted(maps.Keys(a.Input)) {
		f := a.Input[name]
		if f.DynamicDefault != "" || f.OneToOne || f.AuthorizeLink || f.HierarchyDepth != 0 || f.Validator != "" || f.Protected() || f.ManagedFile() || f.Type == "polymorphicRef" || f.Computed != nil || f.Numbering != nil {
			return fmt.Errorf("unsupported action input %s", name)
		}
		if name == m.ID {
			return fmt.Errorf("customActions.%s: input field %q is the record id", k, name)
		}
		if len(f.Copy) > 0 || f.Mode != "" || f.OnDelete != "" || f.OnArchive != "" {
			return declarationError(fmt.Sprintf("customActions.%s: input %q: copy, mode, onDelete and onArchive are only valid on spec fields.", k, name))
		}
		if err := fieldCheck(name, m.ID, f); err != nil {
			return fmt.Errorf("customActions.%s: input: %w", k, err)
		}
		if f.Internal {
			return fmt.Errorf("customActions.%s: input %q cannot be internal", k, name)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(a.Set)) {
		f, ok := m.Fields[name]
		if name == "status" {
			return fmt.Errorf("customActions.%s: set cannot target status, use to", k)
		}
		if !ok {
			for ref, field := range m.Fields {
				if source, found := field.Copy[name]; found {
					return declarationError(fmt.Sprintf("customActions.%s: set names %q, which is copied from %s.%s — change that ref's copy or mode instead.", k, name, ref, source))
				}
			}
			return fmt.Errorf("customActions.%s: set names %q, which is not a declared field", k, name)
		}
		if f.Immutable {
			return fmt.Errorf("customActions.%s: set cannot target immutable field %q", k, name)
		}
		if f.Protected() || f.Parent || f.InputOnly {
			return fmt.Errorf("customActions.%s: invalid set field %q", k, name)
		}
		v := a.Set[name]
		switch src := v.(type) {
		case string:
			if src == "now" || src == "actor" {
				continue
			}
			input, hasPrefix := strings.CutPrefix(src, "input.")
			if !hasPrefix || !ident.MatchString(input) {
				return fmt.Errorf(`customActions.%s: set.%s: %q is not "now", "actor", "input.<field>" or a literal`, k, name, src)
			}
			if _, ok := a.Input[input]; !ok {
				return fmt.Errorf("customActions.%s: set.%s references %s, which is not declared in input", k, name, src)
			}
			continue
		case map[string]any:
			literal, found := src["literal"]
			if len(src) != 1 || !found {
				return fmt.Errorf("customActions.%s: set.%s requires a single literal key", k, name)
			}
			v = literal
		case []any:
			return fmt.Errorf("customActions.%s: set.%s requires arrays inside a literal", k, name)
		}
		if err := f.Validate(v); err != nil {
			return fmt.Errorf("customActions.%s: set.%s: %w", k, name, err)
		}
	}
	return nil
}

var queryCredential = regexp.MustCompile(`(?i)password|credential|token|secret|authorization|privatekey|api[_-]?key|otp|passkey|recoverycodes|mfakey|deliverykey|sessioncookie|^_`)

func projectionInput(m *schema.Module, p *schema.RecordProjection) (map[string]schema.Field, error) {
	if !slices.Contains(m.Actions, "list") || p == nil || p.Limit < 1 || p.Limit > 50 ||
		len(p.Filters) < 1 || len(p.Filters) > 4 || len(p.Columns) < 1 || len(p.Columns) > 8 {
		return nil, fmt.Errorf("record query requires list, 1–4 filters, 1–8 columns and a limit from 1 to 50")
	}
	input := map[string]schema.Field{}
	for i, mapping := range []map[string]string{p.Filters, p.Columns} {
		seen := map[string]bool{}
		for alias, key := range mapping {
			f, ok := m.Fields[key]
			if queryCredential.MatchString(alias) || queryCredential.MatchString(key) ||
				!actionRE.MatchString(alias) || len(alias) > 63 || schema.ReservedField(alias, m.ID) || alias == "prototype" ||
				seen[key] || !ok || !f.Public() || f.Parent || f.Array || f.ReadPermission != "" || f.WritePermission != "" || f.Mask != "" ||
				f.InList != nil && !*f.InList || !slices.Contains([]string{"string", "enum", "boolean", "integer", "number", "decimal", "date", "dateOnly", "timestamp", "uuid"}, f.Type) {
				return nil, fmt.Errorf("record query requires distinct public scalar fields and safe aliases")
			}
			seen[key] = true
			if i == 1 {
				continue
			}
			if !f.ListFilter() || f.Computed != nil {
				return nil, fmt.Errorf("record query filters must be public string, enum or boolean fields")
			}
			limit := 180
			param := schema.Field{Type: "string", Required: true, MaxLength: &limit}
			switch f.Type {
			case "enum":
				param = schema.Field{Type: "enum", Required: true, Values: slices.Clone(f.Values)}
			case "boolean":
				param = schema.Field{Type: "enum", Required: true, Values: []string{"true", "false"}}
			}
			input[alias] = param
		}
	}
	return input, nil
}
