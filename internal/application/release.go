package application

import (
	"context"
	"encoding/json"
	"time"
)

func releaseDigest(m Module, row Record) string {
	return workflowDigest([]any{m.Release, row[m.Release.Field], row[m.ID]})
}

func releaseAllowed(req Request, row Record, now time.Time) bool {
	m := req.Module
	p := m.Release
	maker, _ := row["createdBy"].(Record)
	recipient := text(maker, "userId")
	meta, _ := row["metadata"].(Record)
	var state policyHistory
	raw, err := json.Marshal(meta["workflow"])
	if p == nil || recipient == "" || recipient != text(req.Actor, "userId") || req.Actor["principalType"] == "service" || row["isArchived"] == true || text(row, "status") != p.Granted || fileKey(row[p.Field]) != req.Attachment.Info.ID || err != nil || json.Unmarshal(raw, &state) != nil {
		return false
	}
	return state.Release == releaseDigest(m, row) && state.Fingerprint == workflowDigest(m.WorkflowPolicy) && !now.Before(state.EnteredAt) && now.Before(state.EnteredAt.Add(time.Duration(p.Minutes)*time.Minute))
}

// A preservation decision can arrive after issuance, without changing
// the document revision. Consult the same transaction that read the parent.
func documentHeld(reader Reader, module, id string) bool {
	if unit, ok := reader.(*eventTransaction); ok {
		reader = unit.Tx
	}
	holds, ok := reader.(HoldReader)
	return ok && holds.Held(module, id)
}

// Recheck the current committed parent and caller before each bounded write.
// A changed revision cannot continue a transfer under a replacement grant.
func (a Service) CheckRelease(ctx context.Context, req Request, version int) (int, error) {
	m := scopedModule(req.Module, req.Grants...)
	if req.Route.Action != "downloadFile" || m.Release == nil || m.Authorize == nil || !a.canRead(req, "find") || !a.canRead(req, "downloadFile") {
		return 0, forbidden
	}
	err := a.repo.Transaction(ctx, func(tx Tx) error {
		parent, err := tx.Get(m.Key, req.ID)
		if err != nil {
			return err
		}
		v := revision(parent["version"])
		if v == 0 || version != 0 && v != version || documentHeld(tx, m.Key, req.ID) || !releaseAllowed(req, parent, time.Now().UTC()) || !a.verifiedDocument(m, parent, time.Now().UTC()) || !m.Authorize(req.Actor, "find", parent) || !m.Authorize(req.Actor, "downloadFile", parent) {
			return forbidden
		}
		version = v
		return nil
	})
	return version, err
}

func (a Service) RecordTransfer(ctx context.Context, req Request, version, written, total int, complete bool) error {
	m := req.Module
	event := m.Prefix + "_TRANSFER_INTERRUPTED"
	if complete && written == total {
		event = req.Route.Event
	}
	return a.transaction(ctx, func(tx Tx) error {
		return tx.Audit(Event{Module: m.Key, ID: req.ID, Version: version, Actor: req.Actor, EventName: event, OccurredAt: time.Now().UTC().Format(time.RFC3339Nano), Metadata: Record{"fileId": req.Attachment.Info.ID, "writtenBytes": written, "totalBytes": total}})
	})
}

// Mandate is a preflight result supplied by the authenticated adapter, never
// a client declaration. Recheck the resource, operation and time in the write.
type Mandate struct {
	Subject, Resource, Operation, Purpose string
	From, Until                           time.Time
}

func (g *Mandate) permits(module, action, record, actor, purpose string, now time.Time) bool {
	return g != nil && actor != "" && record != "" && g.Subject == actor && g.Resource == record && g.Operation == module+":"+action && g.Purpose == purpose && !g.From.IsZero() && !now.Before(g.From) && now.Before(g.Until)
}
