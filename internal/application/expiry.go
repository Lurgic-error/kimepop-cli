package application

import (
	"slices"
	"time"
)

// ExpiryCall is set only by the authenticated transport for this one
// request. Neither the actor snapshot nor the audit receives the stamp.
type ExpiryCall struct {
	Record, Proof string
	Until         time.Time
}

type expiryReader interface {
	LiveExpiry(id, scope, record string, revision int, proof string) bool
}

func (a Service) permitsExpiry(tx Reader, m Module, previous, actor Record) bool {
	id, scope := m.ExpiryJob()
	call := a.expiry
	if call == nil || id == "" || call.Record != text(previous, m.ID) || text(actor, "userId") != id ||
		len(a.grants) != 2 || !slices.Contains(a.grants, m.Key+":expire") ||
		!slices.Contains(a.grants, m.Key+":changeStatus") {
		return false
	}
	unit, ok := tx.(*eventTransaction)
	if !ok {
		return false
	}
	queue, ok := unit.Tx.(expiryReader)
	return ok && queue.LiveExpiry(id, scope, call.Record, revision(previous["version"]), call.Proof) &&
		call.Until.After(time.Now())
}
