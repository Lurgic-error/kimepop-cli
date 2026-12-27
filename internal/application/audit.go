package application

import (
	"context"
	"reflect"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type HistoryReader interface {
	History(module, id, event string, visit func(Event) bool) error
}

// The policy controls the label. Never trust client-supplied status metadata
// or expose the stored actor, reason or snapshots through this projection.
func (m Module) WorkflowEvent(from, to string) schema.WorkflowEvent {
	if m.WorkflowPolicy != nil {
		for _, g := range m.WorkflowPolicy.Guards {
			if g.From == from && g.To == to {
				return g.AuditEvent
			}
		}
	}
	return ""
}

func (a Service) history(tx Tx, req Request) ([]Record, error) {
	m, id, actor := req.Module, req.ID, req.Actor
	if !a.canRead(req, "find") || !a.canRead(req, "auditHistory") || !a.canRead(req, req.Route.Action) {
		return nil, forbidden
	}
	current, err := tx.Get(m.Key, id)
	if err != nil {
		return nil, err
	}
	if !m.Authorize(actor, "find", current) || !m.Authorize(actor, req.Route.Action, current) {
		return nil, forbidden
	}
	timeline := false
	label := req.Query.Get("workflowEvent")
	for k, v := range req.Query {
		if k == "workflowEvent" && len(v) == 1 && schema.WorkflowEvent(label).Valid() {
			continue
		}
		if k == "view" && len(v) == 1 && v[0] == "timeline" && req.Route.Action == "auditHistory" && m.Portal != nil && m.Portal.Timeline {
			timeline = true
			continue
		}
		if k != "event" || len(v) != 1 || len(v[0]) > 128 {
			return nil, bad("Invalid history filter")
		}
	}
	history, ok := tx.(*eventTransaction).Tx.(HistoryReader)
	if !ok {
		return nil, forbidden
	}
	result := []Record{}
	err = history.History(m.Key, id, req.Query.Get("event"), func(e Event) bool {
		if e.Module != m.Key || e.ID != id || label != "" && text(e.Metadata, "workflowEvent") != label {
			return true
		}
		for _, snapshot := range []Record{e.Entity, e.Previous} {
			if snapshot != nil && !m.Authorize(actor, "find", snapshot) {
				return true
			}
		}
		if timeline {
			result = append(result, Record{"event": e.EventName, "time": e.OccurredAt, "version": e.Version})
			return len(result) < 100
		}
		changes := Record{}
		for name, f := range m.Fields {
			if !f.Public() || f.InList != nil && !*f.InList {
				continue
			}
			before, after := e.Previous[name], e.Entity[name]
			if !reflect.DeepEqual(before, after) {
				changes[name] = Record{"before": before, "after": after}
			}
		}
		entry := Record{"eventId": e.EventID, "event": e.EventName, "time": e.OccurredAt, "version": e.Version, "correlationId": e.CorrelationID, "changes": changes}
		if name := text(e.Metadata, "workflowEvent"); schema.WorkflowEvent(name).Valid() && len(text(e.Metadata, "workflowReceipt")) == 64 {
			entry["workflowEvent"], entry["workflowReceipt"] = name, text(e.Metadata, "workflowReceipt")
		}
		result = append(result, entry)
		return len(result) < 100
	})
	if err != nil {
		return nil, err
	}
	return result, tx.Audit(Event{Module: m.Key, ID: id, EventName: req.Route.Event, OccurredAt: time.Now().UTC().Format(time.RFC3339Nano), Actor: actor, Metadata: Record{"count": len(result)}})
}

// AuditDenial is separate from the rejected business transaction. Pass only
// the verified principal and static route metadata. Never persist URI values,
// submitted data, authorization headers or permission lists.
func (a Service) AuditDenial(ctx context.Context, actor Record, module, action, permission string) error {
	principal := Record{}
	for _, key := range []string{"userId", "tenantId", "principalType"} {
		if value := text(actor, key); value != "" {
			principal[key] = value
		}
	}
	return a.transaction(ctx, func(tx Tx) error {
		return tx.Audit(Event{Module: "_kp_security", EventName: "AUTHORIZATION_DENIED", Actor: principal, Metadata: Record{"module": module, "action": action, "permission": permission}, OccurredAt: time.Now().UTC().Format(time.RFC3339Nano)})
	})
}
