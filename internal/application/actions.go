package application

import (
	"errors"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// ActionContext exposes policy-checked reads and nested calls. It never
// exposes the database transaction or raw credential-bearing records.
type ActionContext struct {
	state                               *processFields
	Events                              []HookEvent
	Record, Input, Actor, Changes, Meta Record
	Status                              string
	Data                                any
	app                                 Service
	tx                                  Tx
	deps                                []string
	readOnly                            bool
	principal                           Record
}

// HookEvent carries a supplementary notification. The runtime supplies the
// authenticated actor, time, correlation ID and default entity.
type HookEvent struct {
	Name             string
	Entity, Metadata Record
}

type ActionHook func(*ActionContext) error

func Reject(message string) error { return rule(message) }

func (c *ActionContext) dependency(key string) (Module, error) {
	for _, m := range c.app.modules {
		if m.Key == key && slices.Contains(c.deps, key) {
			return m, nil
		}
	}
	return Module{}, forbidden
}

// Enterprise calls need the target permission as well as declared use and
// record policy. Grants never enter mutable hook input or audit snapshots.
func (c *ActionContext) allowed(m Module, action string) bool {
	if c.app.auth.Authority == nil {
		return true
	}
	for _, r := range m.Routes {
		if r.Action != action || r.Bulk || strings.TrimSpace(r.Permission) == "" {
			continue
		}
		return c.app.auth.Allows(c.principal, c.app.grants, r.Permission)
	}
	return false
}

func (c *ActionContext) Find(key, id string) (Record, error) {
	m, err := c.dependency(key)
	if err != nil {
		return nil, err
	}
	if !c.allowed(m, "find") {
		return nil, forbidden
	}
	r, err := c.tx.Get(key, id)
	if err != nil {
		return nil, err
	}
	if r["isArchived"] == true {
		return nil, ErrNotFound
	}
	if !m.Authorize(c.principal, "find", r) {
		return nil, forbidden
	}
	return public(m, r, false), nil
}

func (c *ActionContext) List(key string, filter map[string]string) ([]Record, error) {
	rows, _, err := c.list(key, filter, listWindow{})
	return rows, err
}

// ListPage reads active records in ID order inside the action transaction.
// It returns at most limit records and whether another permitted row exists.
func (c *ActionContext) ListPage(key string, filter map[string]string, page, limit int) ([]Record, bool, error) {
	if page < 1 || page > 1_000_000 || limit < 1 || limit > 100 {
		return nil, false, bad("Invalid page or limit")
	}
	return c.list(key, filter, listWindow{start: (page - 1) * limit, limit: limit, omitTotal: true})
}

func (c *ActionContext) list(key string, filter map[string]string, window listWindow) ([]Record, bool, error) {
	m, err := c.dependency(key)
	if err != nil {
		return nil, false, err
	}
	if !c.allowed(m, "list") {
		return nil, false, forbidden
	}
	q := Query{Equal: map[string]string{"isArchived": "false"}}
	for k, v := range filter {
		f, ok := m.Fields[k]
		if !ok || !f.Public() {
			return nil, false, bad("Invalid field " + k)
		}
		if err := q.setFilter(k, v, f.Type == "boolean"); err != nil {
			return nil, false, err
		}
	}
	rows, visible, err := window.collect(c.tx, m, c.principal, q)
	return rows, window.hasNext(visible), err
}

// Call uses the enclosing transaction. Only explicitly declared dependencies
// are available. A read-only hook cannot call a mutating service.
func (c *ActionContext) Call(key, name, id string, input Record) (any, error) {
	m, err := c.dependency(key)
	if err != nil {
		return nil, err
	}
	if c.app.depth >= 32 {
		return nil, rule("Too many nested actions")
	}
	for _, r := range m.Routes {
		if r.Action != name || r.Bulk {
			continue
		}
		if m.ValidateCreate && name == "validateCreate" || m.FileAction(name) || m.ExportAction(name) || !c.allowed(m, name) || c.readOnly && r.Method != "GET" {
			return nil, forbidden
		}
		app := c.app
		app.depth++
		if a, ok := m.CustomActions[name]; ok && a.Target != "record" {
			out, err := app.runAction(c.tx, m, r, nil, detached(input), c.principal)
			if err != nil {
				return nil, err
			}
			return out.Data, nil
		}
		if r.Method == "GET" {
			return c.Find(key, id)
		}
		return app.write(c.tx, m, r, c.principal, id, detached(input), nil)
	}
	return nil, forbidden
}

func (a Service) runAction(tx Tx, m Module, route schema.Route, r, input, actor Record) (*ActionContext, error) {
	action := m.CustomActions[route.Action]
	if action.Target != "record" && (m.Authorize == nil || !m.Authorize(actor, route.Action, nil)) {
		return nil, forbidden
	}
	if input == nil {
		input = Record{}
	}
	for k, v := range input {
		f, ok := action.Input[k]
		if !ok {
			return nil, bad("Unknown field " + k)
		}
		if _, list := v.([]any); f.Array && !list && v != nil {
			v = []any{v}
		}
		input[k] = normalize(f, v)
	}
	var missing []string
	for name, f := range action.Input {
		if v, ok := input[name]; f.Required && (!ok || v == "") {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		slices.Sort(missing)
		return nil, invalidField(strings.Join(missing, ","), "Missing required field(s): "+strings.Join(missing, ", ")+".")
	}
	defaults(action.Input, input)
	if err := validate(action.Input, input); err != nil {
		return nil, err
	}
	if err := a.resolveReferences(tx, action.Input, nil, input, actor); err != nil {
		return nil, err
	}
	current, _ := r["status"].(string)
	if len(action.From) > 0 && !slices.Contains(action.From, current) {
		return nil, Problem{Code: "BUSINESS_RULE_ERROR", Field: "status", Message: route.Action + " requires status " + strings.Join(action.From, " or ") + "; the " + m.Entity + " is " + current + "."}
	}
	ctx := &ActionContext{app: a, tx: tx, Record: public(m, r, false), Input: input, Actor: detached(actor), principal: detached(actor), Changes: Record{}, deps: append(slices.Clone(action.Uses), m.Key), readOnly: action.Target == "query"}
	if action.Builtin == "records" {
		return ctx, ctx.projectRecords(m, route, action)
	}
	if action.Target == "record" {
		ctx.state = &processFields{module: m, source: r, writes: Record{}}
	}
	for k, v := range action.Set {
		switch s := v.(type) {
		case string:
			switch {
			case s == "now":
				v = time.Now().UTC().Format(time.RFC3339Nano)
			case s == "actor":
				v = detached(actor)
			case strings.HasPrefix(s, "input."):
				v = input[s[6:]]
			}
		case map[string]any:
			v = s["literal"]
		}
		ctx.Changes[k] = v
	}
	start := queueStart(tx)
	if hook := m.Hooks[route.Action]; hook != nil {
		if err := hook(ctx); err != nil {
			return nil, err
		}
	}
	if len(action.Output) > 0 {
		data, ok := ctx.Data.(Record)
		if !ok || validate(action.Output, data) != nil {
			return nil, errors.New("invalid action response")
		}
		for k := range data {
			if _, ok := action.Output[k]; !ok {
				return nil, errors.New("unexpected action response field")
			}
		}
	}
	for _, extra := range ctx.Events {
		if strings.TrimSpace(extra.Name) == "" {
			return nil, errors.New(route.Action + " hook returned an event without a name")
		}
	}
	if action.Target != "record" {
		if action.Target == "collection" {
			primary := Event{EventName: route.Event, Module: m.Key, Reason: text(input, "reason"), Metadata: ctx.Meta, Actor: actor, OccurredAt: time.Now().UTC().Format(time.RFC3339Nano)}
			if err := a.publishAction(tx, m, primary, ctx, start); err != nil {
				return nil, err
			}
		}
		return ctx, nil
	}
	// Keep the original Go Apply hook for projects created before per-action hooks.
	legacy := public(m, r, false)
	maps.Copy(legacy, ctx.Changes)
	if err := m.Apply(route.Action, legacy, input, detached(actor)); err != nil {
		return nil, rule(err.Error())
	}
	for k, v := range legacy {
		if !reflect.DeepEqual(v, r[k]) {
			ctx.Changes[k] = v
		}
	}
	for k, v := range ctx.Changes {
		f, ok := m.Fields[k]
		if !ok || f.Immutable || f.Parent || f.InputOnly || secretField(m, k) {
			return nil, rule("Protected change " + k)
		}
		for _, ref := range m.Fields {
			if _, copy := ref.Copy[k]; copy {
				return nil, rule("Protected copy " + k)
			}
		}
		r[k] = normalize(f, v)
	}
	if ctx.state != nil {
		maps.Copy(r, ctx.state.writes)
		ctx.Events = append(ctx.Events, ctx.state.notifications...)
	}
	if len(action.To) == 1 && ctx.Status == "" {
		ctx.Status = action.To[0]
	}
	if ctx.Status != "" || len(action.To) > 0 {
		if !slices.Contains(action.To, ctx.Status) {
			return nil, rule("Action must select a declared target status")
		}
		if ctx.Status != current {
			if reason := text(input, "reason"); reason != "" {
				r["metadata"].(Record)["lastStatusReason"] = reason
			}
			if err := transition(m, r, ctx.Status); err != nil {
				return nil, err
			}
		}
	}
	return ctx, nil
}

// projectRecords uses the same scoped module, list grant and row checks as
// a list request. Repeat both grant checks for calls from another action.
func (c *ActionContext) projectRecords(m Module, route schema.Route, action schema.Action) error {
	p := action.Projection
	actor := c.principal
	allowed := func(permission string) bool { return c.app.auth.Allows(actor, c.app.grants, permission) }
	if p == nil || text(actor, "userId") == "" || !allowed(action.Permission) ||
		!slices.ContainsFunc(m.Routes, func(r schema.Route) bool {
			return r.Action == "list" && !r.Bulk && allowed(r.Permission)
		}) {
		return forbidden
	}
	q := Query{Equal: map[string]string{"isArchived": "false"}}
	for alias, key := range p.Filters {
		if err := q.setFilter(key, text(c.Input, alias), m.Fields[key].Type == "boolean"); err != nil {
			return err
		}
	}
	items := []Record{}
	truncated := false
	err := c.tx.Visit(m.Key, q, func(row Record) bool {
		if row["isArchived"] == true || !m.Authorize(actor, "find", row) {
			return true
		}
		// Recheck string equality for stores with a case-insensitive collation.
		for alias, key := range p.Filters {
			var value any = c.Input[alias]
			if q.Boolean[key] {
				value = value == "true"
			}
			if row[key] != value {
				return true
			}
		}
		if len(items) == p.Limit {
			truncated = true
			return false
		}
		public := presentation(m, row, true, c.app.grants)
		item := Record{}
		for alias, key := range p.Columns {
			if value, ok := public[key]; ok && value != nil {
				switch reflect.TypeOf(value).Kind() {
				case reflect.String, reflect.Bool, reflect.Int, reflect.Int64, reflect.Float64:
					item[alias] = value
				}
			}
		}
		items = append(items, item)
		return true
	})
	if err != nil {
		return err
	}
	c.Data = Record{"items": items, "truncated": truncated}
	if m.AuditReads {
		return c.tx.Audit(Event{Module: m.Key, Actor: actor, EventName: m.Prefix + "_READ", OccurredAt: time.Now().UTC().Format(time.RFC3339Nano), Metadata: Record{"action": route.Action}})
	}
	return nil
}
