package application

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
)

// Strong tags bind the public representation, including its revision.
func Tag(value any) string {
	raw, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	return fmt.Sprintf(`"%x"`, sha256.Sum256(raw))
}
func Matches(header, tag string, weak bool) bool {
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimSpace(part)
		if weak {
			part = strings.TrimPrefix(part, "W/")
		}
		if part == "*" || part == tag && tag != "" {
			return true
		}
	}
	return false
}

// A typed value in a fresh response can be a JSON object on replay.
// Normalize key order without coercing exact numbers to binary floats.
func receiptTag(row Record) string {
	raw, err := json.Marshal(row)
	if err != nil {
		return ""
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var normalized Record
	if decoder.Decode(&normalized) != nil {
		return ""
	}
	return Tag(normalized)
}

type Receipt struct{ Fingerprint, ID, Tag string }
type Receipts interface {
	Claim(key, fingerprint string, now, expiry int64) (Receipt, bool, error)
	Complete(key string, result Receipt) error
}

func (a Service) once(tx Tx, req Request, run func() error, data *any) error {
	if req.IdempotencyKey == "" {
		return run()
	}
	m, r := req.Module, req.Route
	window := m.ReplayWindow(r.Action)
	if window <= 0 || m.IAM || r.Bulk || len(req.IdempotencyKey) > 200 || strings.TrimSpace(req.IdempotencyKey) == "" {
		return bad("Unsupported idempotency key")
	}
	if text(req.Actor, "userId") == "" || !a.auth.Allows(req.Actor, req.Grants, r.Permission) {
		return forbidden
	}
	unit, ok := tx.(*eventTransaction)
	if !ok {
		return bad("Missing transaction")
	}
	repo, ok := unit.Tx.(Receipts)
	if !ok {
		return bad("Receipts unavailable")
	}
	key := Tag([]string{m.Key, text(req.Actor, "tenantId"), text(req.Actor, "userId"), text(req.Actor, "principalType"), text(req.Actor, "purpose"), req.IdempotencyKey})
	fingerprint := Tag([]any{r.Action, req.ID, req.Items, req.Patch, req.Merge, req.Match, req.NoneMatch, req.Query})
	if command, ok := m.CustomActions[r.Action]; ok {
		if req.ID == "" || req.Delegation != nil || m.RequiredDelegation(r.Action) != nil || command.Target != "record" || command.Async || command.Builtin != "" || len(req.Items) != 1 || fingerprint == "" {
			return bad("Unsupported command replay")
		}
		fingerprint = Tag([]any{fingerprint, command, req.Actor["organizationId"]})
	}
	if fingerprint == "" {
		return bad("Invalid request")
	}
	now := time.Now().Unix()
	saved, fresh, err := repo.Claim(key, fingerprint, now, now+int64(window))
	if err != nil {
		return err
	}
	if fresh {
		if err = run(); err != nil {
			return err
		}
		row, ok := (*data).(Record)
		if !ok || text(row, m.ID) == "" {
			return ErrConflict
		}
		tag := receiptTag(row)
		if tag == "" {
			return ErrConflict
		}
		return repo.Complete(key, Receipt{Fingerprint: fingerprint, ID: text(row, m.ID), Tag: tag})
	}
	if saved.Fingerprint != fingerprint {
		return ErrConflict
	}
	if !a.canRead(req, "find") {
		return forbidden
	}
	row, err := tx.Get(m.Key, saved.ID)
	if err != nil {
		return err
	}
	if !m.Authorize(req.Actor, "find", row) || !m.Authorize(req.Actor, r.Action, row) {
		return forbidden
	}
	out := public(m, row, false)
	if saved.Tag == "" || saved.Tag != receiptTag(out) {
		return ErrConflict
	}
	*data = out
	return nil
}

// ResponseTag scopes conditional reads and writes identically. The client
// must revalidate every read, so cached data never bypasses current policy.
func (auth Auth) ResponseTag(module string, actor Record, grants []string, data any) string {
	if !auth.PrivateCache || auth.Authority == nil {
		return Tag(data)
	}
	scope := slices.Clone(grants)
	slices.Sort(scope)
	tenant, service := auth.Authority.Scope()
	return Tag([]any{"kp-private-v1", auth.Issuer, tenant, service, module, actor, slices.Compact(scope), data})
}
