package application

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Snapshot only the persisted public values. Inputs can contain credentials
// or transient request fields and must never be attached to an audit event.
func (e Event) snapshots(m Module, previous, current Record) Event {
	e.Previous = public(m, previous, false)
	e.Entity = public(m, current, false)
	if e.Previous != nil && e.Entity != nil {
		e.Changes = Record{}
		for k, v := range e.Entity {
			if !reflect.DeepEqual(e.Previous[k], v) {
				e.Changes[k] = v
			}
		}
		for k := range e.Previous {
			if _, ok := e.Entity[k]; !ok {
				e.Changes[k] = nil
			}
		}
	}
	return e
}

type correlationKey struct{}

// DeliveryJournal participates in the same unit of work as the business
// change and audit. Adapters must keep external I/O out of Check and Stage.
type DeliveryJournal interface {
	Check(Tx) error
	Stage(Tx, []Event) error
	Committed()
}

type deliveryJournalKey struct{}

func WithDeliveryJournal(ctx context.Context, journal DeliveryJournal) context.Context {
	if previous, ok := ctx.Value(deliveryJournalKey{}).(DeliveryJournal); ok {
		journal = jointJournal{previous, journal}
	}
	return context.WithValue(ctx, deliveryJournalKey{}, journal)
}

// A portal receipt must commit or roll back with all downstream deliveries.
type jointJournal [2]DeliveryJournal

func (j jointJournal) Check(tx Tx) error {
	for _, part := range j {
		if err := part.Check(tx); err != nil {
			return err
		}
	}
	return nil
}
func (j jointJournal) Stage(tx Tx, events []Event) error {
	for _, part := range j {
		if err := part.Stage(tx, events); err != nil {
			return err
		}
	}
	return nil
}
func (j jointJournal) Committed() {
	for _, part := range j {
		part.Committed()
	}
}

func WithCorrelationID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, correlationKey{}, id)
}

type eventTransaction struct {
	Tx
	correlationID string
	pending       []Event
	local         map[string]bool
	hasJournal    bool
	batchCreates  []Event
}

// A bulk create has one audit, broker message and local notification. Only
// the delivery journal needs the public rows. Distinguish even identical
// payloads by their position within the same committed audit.
func (t *eventTransaction) auditBulkCreate(m Module, event Event, rows []Record) error {
	if err := t.Audit(event); err != nil || !t.hasJournal || m.IAM || m.Key == "auth" {
		return err
	}
	batch := t.pending[len(t.pending)-1]
	t.batchCreates = slices.Grow(t.batchCreates, len(rows))
	for i, row := range rows {
		t.batchCreates = append(t.batchCreates, Event{
			Operation: "create", Module: m.Key, ID: text(row, m.ID), Version: 1,
			EventID: batch.EventID + "." + strconv.Itoa(i), OccurredAt: batch.OccurredAt,
			CorrelationID: batch.CorrelationID, Entity: detached(row),
		})
	}
	return nil
}

func (t *eventTransaction) Audit(e Event) error {
	if e.Metadata == nil {
		e.Metadata = Record{}
	}
	e.EventID = rand.Text()
	e.CorrelationID = t.correlationID
	return t.queue(e, true)
}

func (t *eventTransaction) queue(e Event, durable bool) error {
	if durable {
		if err := t.Tx.Audit(e); err != nil {
			return err
		}
	} else {
		if t.local == nil {
			t.local = map[string]bool{}
		}
		t.local[e.EventID] = true
	}
	// Detach nested maps and slices from the response before handing them to subscribers.
	data, err := json.Marshal(e)
	if err != nil {
		return err
	}
	var snapshot Event
	if err := json.Unmarshal(data, &snapshot); err != nil {
		return err
	}
	snapshot.Operation = e.Operation
	t.pending = append(t.pending, snapshot)
	return nil
}

// The audit log is durable inside the transaction. In-process handlers run
// only after the outermost commit, including for nested service calls.
func (a Service) transaction(ctx context.Context, fn func(Tx) error) error {
	id, _ := ctx.Value(correlationKey{}).(string)
	journal, _ := ctx.Value(deliveryJournalKey{}).(DeliveryJournal)
	var unit *eventTransaction
	err := a.repo.Transaction(ctx, func(tx Tx) error {
		unit = &eventTransaction{Tx: tx, correlationID: id, hasJournal: journal != nil}
		if journal != nil {
			if err := journal.Check(tx); err != nil {
				return err
			}
		}
		if err := fn(unit); err != nil {
			return err
		}
		if journal != nil {
			var audited []Event
			for _, event := range unit.pending {
				if !unit.local[event.EventID] && event.Module != "auth" {
					audited = append(audited, event)
				}
			}
			if err := journal.Stage(tx, append(audited, unit.batchCreates...)); err != nil {
				return err
			}
		}
		if queue, ok := tx.(Outbox); ok {
			for _, e := range unit.pending {
				if e.Module == "auth" || unit.local[e.EventID] {
					continue
				} // Authentication audits can carry an email as the identifier.
				if err := queue.Enqueue(Message{SchemaVersion: 1, CorrelationID: e.CorrelationID, EventID: e.EventID, Name: e.EventName, Module: e.Module, ID: e.ID, Version: e.Version, OccurredAt: e.OccurredAt, TenantID: text(e.Actor, "tenantId")}); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if journal != nil {
		journal.Committed()
	}
	for _, e := range unit.pending {
		for _, m := range a.modules {
			if m.Key != e.Module && !(e.Module == "auth" && m.IAM && m.Key == "users") {
				handlers := m.foreign[eventSource{e.Module, e.EventName}]
				if len(handlers) > 0 {
					// A foreign module receives a notification, never a private audit row.
					notice := Event{Module: e.Module, EventName: e.EventName, EventID: e.EventID, ID: e.ID, Version: e.Version, OccurredAt: e.OccurredAt, CorrelationID: e.CorrelationID}
					if m.OnEvent != nil {
						notify(m.OnEvent, notice)
					}
					for _, handler := range handlers {
						notify(handler, notice)
					}
				}
				continue
			}
			if m.OnEvent != nil {
				notify(m.OnEvent, e)
			}
			for _, handler := range m.subscribers[e.EventName] {
				notify(handler, e)
			}
		}
	}
	return nil
}

// A committed request must not be retried because a local observer failed.
func notify(handler func(Event), e Event) {
	defer func() {
		if recover() != nil {
			slog.Error("post-commit subscriber failed", "eventId", e.EventID, "module", e.Module, "eventName", e.EventName)
		}
	}()
	e.Actor, e.Metadata = detached(e.Actor), detached(e.Metadata)
	e.Entity, e.Previous, e.Changes = detached(e.Entity), detached(e.Previous), detached(e.Changes)
	handler(e)
}

type eventSource struct{ module, name string }

// SubscribeFrom registers best-effort notifications from another module
// in the same service. Handlers must reauthorize any subsequent record read.
func (m *Module) SubscribeFrom(source Module, name string, handlers ...func(Event)) error {
	if source.Key == "" || source.Key == m.Key || source.IAM || !source.declaresEvent(name) || len(handlers) == 0 {
		return fmt.Errorf("invalid source event %q", name)
	}
	for _, h := range handlers {
		if h == nil {
			return fmt.Errorf("nil handler for %s", name)
		}
	}
	if m.foreign == nil {
		m.foreign = make(map[eventSource][]func(Event))
	}
	key := eventSource{source.Key, name}
	m.foreign[key] = append(m.foreign[key], handlers...)
	return nil
}

// Subscribe registers ordered post-commit handlers before serving requests.
// The module-wide OnEvent hook runs once before these listeners.
func (m *Module) Subscribe(name string, handlers ...func(Event)) error {
	if !m.declaresEvent(name) {
		return fmt.Errorf("unknown subscriber key %q", name)
	}
	for _, h := range handlers {
		if h == nil {
			return fmt.Errorf("nil handler for %s", name)
		}
	}
	if m.subscribers == nil {
		m.subscribers = make(map[string][]func(Event))
	}
	m.subscribers[name] = append(m.subscribers[name], handlers...)
	return nil
}

func queueStart(tx Tx) int {
	if unit, ok := tx.(*eventTransaction); ok {
		return len(unit.pending)
	}
	return 0
}

// The primary event and additional notifications precede nested actions in
// delivery order. Audit rows stay in the order of the underlying writes.
func (a Service) publishAction(tx Tx, m Module, primary Event, hook *ActionContext, start int) error {
	nestedEnd := queueStart(tx)
	if err := tx.Audit(primary); err != nil {
		return err
	}
	unit, ok := tx.(*eventTransaction)
	if !ok {
		return nil
	}
	// Service-owned notifications are appended after the authored hook.
	// They must remain in this module and share its parent revision.
	requiredFrom := len(hook.Events)
	if hook.state != nil {
		requiredFrom -= len(hook.state.notifications)
	}
	for i, extra := range hook.Events {
		owner := m
		required := i >= requiredFrom
		declared := required
		if !required {
			for _, candidate := range a.modules {
				if candidate.declaresEvent(extra.Name) {
					owner = candidate
					declared = true
					break
				}
			}
		}
		entity := extra.Entity
		if entity == nil {
			entity = primary.Entity
		}
		e := Event{EventName: extra.Name, Module: owner.Key, Actor: primary.Actor, OccurredAt: primary.OccurredAt, Entity: public(owner, public(m, entity, false), false), Metadata: extra.Metadata}
		e.ID = text(e.Entity, owner.ID)
		e.Version = revision(e.Entity["version"])
		if required {
			e.Version = primary.Version
		}
		if declared {
			if err := unit.Audit(e); err != nil {
				return err
			}
		} else {
			e.EventID, e.CorrelationID = rand.Text(), unit.correlationID
			if err := unit.queue(e, false); err != nil {
				return err
			}
		}
	}
	if nestedEnd > start {
		own := slices.Clone(unit.pending[nestedEnd:])
		copy(unit.pending[start+len(own):], unit.pending[start:nestedEnd])
		copy(unit.pending[start:], own)
	}
	return nil
}

func (m Module) declaresEvent(name string) bool {
	if name == "" {
		return false
	}
	if m.Prefix != "" && name == m.Prefix+"_COPIES_SYNCED" {
		for _, f := range m.Fields {
			if f.Type == "ref" && f.Mode == "sync" {
				return true
			}
		}
		return false
	}
	return slices.ContainsFunc(m.Routes, func(r schema.Route) bool { return r.Event == name })
}

// Classify IAM writes from the resulting snapshots. A client or hook cannot
// supply the classification, and the index does not duplicate grant values.
func (e Event) classifyAdministration(m Module) Event {
	if !m.IAM || m.Key != "users" && m.Key != "roles" {
		return e
	}
	e.Metadata = maps.Clone(e.Metadata)
	if e.Metadata == nil {
		e.Metadata = Record{}
	}
	e.Metadata["administrative"] = true
	delete(e.Metadata, "permissionFields")
	var fields []string
	for _, field := range []string{"directPermissions", "permissions", "roles"} {
		if !slices.Equal(grantList(e.Previous[field]), grantList(e.Entity[field])) {
			fields = append(fields, field)
		}
	}
	if len(fields) > 0 {
		e.Metadata["permissionFields"] = strings.Join(fields, ",")
	}
	return e
}
