package application

import (
	"encoding/json"
	"slices"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/process"
)

// A typed operation owns its private snapshot. General hooks and action
// inputs still cannot inspect or change classified fields.
type processFields struct {
	notifications  []HookEvent
	module         Module
	source, writes Record
}

func (c *ActionContext) processField(field, permission string) (string, string, error) {
	if c.state == nil || c.readOnly || !c.app.auth.Allows(c.principal, c.app.grants, permission) {
		return "", "", forbidden
	}
	m := c.state.module
	f := m.Fields[field]
	if !f.Internal || f.Type != "string" || f.Classification != "confidential" || f.ReadPermission == "" || f.Array || f.Parent || f.Immutable || c.state.writes[field] != nil {
		return "", "", forbidden
	}
	id := text(c.state.source, m.ID)
	actor := text(c.principal, "userId")
	if id == "" || actor == "" {
		return "", "", forbidden
	}
	return id, actor, nil
}

// ServiceLevel binds an authorized record action to an SLA. Pass a fixed
// command from the hook. Only begin uses the supplied policy and calendar.
func (c *ActionContext) ServiceLevel(field, kind string, policy process.ServiceLevel, calendar process.Calendar, extra time.Duration) error {
	if (kind == "extend" || kind == "deny") && c.businessPrincipal().Automated {
		return forbidden
	}
	permission := "sla:" + kind
	id, actor, err := c.processField(field, permission)
	if err != nil {
		return err
	}
	m := c.state.module
	current := c.state.source[field]
	at := c.app.recordTime()
	var next process.SLAState
	var events []process.SLAEvent
	if kind == "begin" {
		if current != nil || extra != 0 {
			return rule("service level already initialized or invalid")
		}
		next, err = policy.Begin(id, calendar, at)
		events = []process.SLAEvent{{Kind: "sla.started"}}
	} else {
		var state process.SLAState
		raw, ok := current.(string)
		if !ok || json.Unmarshal([]byte(raw), &state) != nil || id != state.ID {
			return rule("invalid service level state")
		}
		next, events, err = state.Apply(process.SLACommand{Kind: kind, Actor: actor, Permissions: []string{permission}, Reason: text(c.Input, "reason"), At: at, By: extra})
	}
	if err != nil {
		return rule("invalid service level operation")
	}
	data, err := json.Marshal(next)
	if err != nil {
		return err
	}
	c.state.writes[field] = string(data)
	for _, e := range events {
		c.state.notifications = append(c.state.notifications, HookEvent{Name: e.Kind, Entity: Record{m.ID: id}, Metadata: Record{"policy": next.Policy.Name, "revision": next.Policy.Version, "due": next.Due.UTC().Format(time.RFC3339Nano)}})
	}
	return nil
}

func (c *ActionContext) businessPrincipal() process.Principal {
	return process.Principal{ID: text(c.principal, "userId"), Tenant: text(c.principal, "tenantId"), Automated: text(c.principal, "principalType") != "human", Permissions: slices.Clone(c.app.grants)}
}

// ReferenceCodes is intended for an authorized query action. It returns only
// the published versioned DTO. The caller chooses the owning register.
func (c *ActionContext) ReferenceCodes(h process.History[process.Register]) error {
	if !c.readOnly {
		return forbidden
	}
	now := c.app.recordTime()
	result, err := process.Codes(h, c.businessPrincipal(), now, now)
	if err != nil {
		return forbidden
	}
	c.Data = result
	return nil
}

// StartProcess binds a trusted definition and facts to this record.
func (c *ActionContext) StartProcess(field string, w process.Workflow, facts process.Facts) error {
	id, _, err := c.processField(field, "flow:submit")
	if err != nil {
		return err
	}
	if c.state.source[field] != nil {
		return rule("workflow already started")
	}
	f, err := w.Start(id, c.businessPrincipal(), c.app.recordTime(), facts)
	if err != nil {
		return forbidden
	}
	return c.saveProcess(field, f, "submitted")
}

func (c *ActionContext) loadProcess(field, permission string) (process.Flow, error) {
	id, _, err := c.processField(field, permission)
	if err != nil {
		return process.Flow{}, err
	}
	var f process.Flow
	p := c.businessPrincipal()
	if p.Automated || p.Tenant == "" || json.Unmarshal([]byte(text(c.state.source, field)), &f) != nil || f.ID != id || f.Tenant != p.Tenant {
		return process.Flow{}, forbidden
	}
	return f, nil
}

// ProcessDecision uses the original verified actor even if the hook has
// modified its public snapshot. Bind a specific kind to each route.
func (c *ActionContext) ProcessDecision(field string, d process.Directory, revision int, cmd process.FlowCommand, files process.FileAccess) error {
	f, err := c.loadProcess(field, "flow:act")
	if err != nil {
		return err
	}
	if err = f.Apply(c.businessPrincipal(), d, revision, c.app.recordTime(), cmd, files); err != nil {
		return forbidden
	}
	return c.saveProcess(field, f, cmd.Kind)
}
func (c *ActionContext) MigrateProcess(field string, revision int, w process.Workflow, reason string) error {
	f, err := c.loadProcess(field, "flow:manage")
	if err != nil {
		return err
	}
	if err = f.Migrate(c.businessPrincipal(), revision, c.app.recordTime(), w, reason); err != nil {
		return forbidden
	}
	return c.saveProcess(field, f, "migrated")
}
func (c *ActionContext) saveProcess(field string, f process.Flow, kind string) error {
	data, err := json.Marshal(f)
	if err != nil || len(data) > 1<<20 {
		return rule("workflow snapshot exceeds storage limit")
	}
	c.state.writes[field] = string(data)
	c.state.notifications = append(c.state.notifications, HookEvent{Name: "workflow." + kind, Entity: Record{c.state.module.ID: f.ID}, Metadata: Record{"version": f.Workflow.Version, "revision": f.Revision, "status": f.Status}})
	return nil
}
