package application

import (
	"crypto/rand"
	"errors"
	"slices"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

const privacyModule = "_kp_privacy"

// Bind the request to a verified identity, one purpose and a record revision.
// A privacy role never grants access to the underlying resource.
func (a Service) privacyContext(tx Tx, q Request) (Record, error) {
	m, actor := q.Module, q.Actor
	if a.auth.Authority == nil || m.PrivacySubject == "" || m.IAM || actor["principalType"] != "human" || text(actor, "userId") == "" || text(actor, "tenantId") == "" || text(actor, "purpose") == "" || !a.canRead(q, "find") || !a.canRead(q, q.Route.Action) {
		return nil, forbidden
	}
	row, err := tx.Get(m.Key, q.ID)
	if err != nil {
		return nil, err
	}
	if !m.Authorize(actor, "find", row) || !m.Authorize(actor, q.Route.Action, row) || text(row, m.PrivacySubject) == "" || revision(row["version"]) == 0 {
		return nil, forbidden
	}
	return Record{"module": m.Key, "record": q.ID, "revision": row["version"], "subject": row[m.PrivacySubject], "tenant": actor["tenantId"], "purpose": actor["purpose"], "archived": row["isArchived"] == true}, nil
}

func privacyAudit(tx Tx, q Request, key, change, reference string, version int) error {
	event := q.Route.Event
	if change == "PRIVACY_FULFILLED" {
		event = change
	}
	return tx.Audit(Event{Module: privacyModule, ID: key, Actor: Record{"userId": q.Actor["userId"], "tenantId": q.Actor["tenantId"], "purpose": q.Actor["purpose"]}, Version: version, EventName: event, Metadata: Record{"outcome": change}, Reason: reference, OccurredAt: time.Now().UTC().Format(time.RFC3339Nano)})
}

func (a Service) managePrivacy(tx Tx, q Request) (Record, error) {
	if len(q.Items) != 1 || len(q.Query) > 0 || q.Match != "" || q.NoneMatch != "" {
		return nil, bad("Invalid privacy command")
	}
	scope, err := a.privacyContext(tx, q)
	if err != nil {
		return nil, err
	}
	input, action := q.Items[0], q.Route.Action
	actor := text(q.Actor, "userId")
	if (action == "privacyReview") == (actor == scope["subject"]) {
		return nil, forbidden
	}
	if action == "consent" {
		return recordConsent(tx, q, input, scope)
	}
	reference := text(input, "reference")
	if !caseReference.MatchString(reference) {
		return nil, bad("Expected a case reference")
	}
	key := text(input, "requestId")
	state, event, version := "pending", "PRIVACY_REQUESTED", 1
	if action == "privacyRequest" {
		kind, field := text(input, "kind"), text(input, "field")
		for k := range input {
			if k != "kind" && k != "field" && k != "reference" {
				return nil, bad("Invalid request field")
			}
		}
		if _, present := input["field"]; present && input["field"] != field {
			return nil, bad("Invalid field")
		}
		if kind == "correction" {
			f, ok := q.Module.Fields[field]
			if !ok || f.Locked() || f.Computed != nil || f.Numbering != nil || field == q.Module.PrivacySubject {
				return nil, bad("Invalid correction field")
			}
		} else if field != "" || kind != "access" && kind != "erasure" {
			return nil, bad("Invalid request kind")
		}
		if (kind == "erasure") != (scope["archived"] == true) {
			return nil, rule("Erasure requires an archived record. Access and correction require active records.")
		}
		key = rand.Text()
		scope["kind"], scope["field"] = kind, field
	} else {
		decision := text(input, "decision")
		if len(input) != 3 || !caseReference.MatchString(key) || decision != "approve" && decision != "reject" {
			return nil, bad("Invalid decision")
		}
		scope, err = privacyCase(tx, key, "pending", scope)
		if err != nil {
			return nil, err
		}
		state, event, version = "rejected", "PRIVACY_REJECTED", 2
		if decision == "approve" {
			state, event = "approved", "PRIVACY_APPROVED"
		}
		scope["reviewer"] = actor
		scope["expires"] = time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339Nano)
	}
	scope["state"], scope["version"] = state, version
	if err := tx.Save(privacyModule, key, version, scope); err != nil {
		return nil, err
	}
	return Record{"requestId": key, "state": state}, privacyAudit(tx, q, key, event, reference, version)
}

func privacyCase(tx Tx, key, state string, scope Record) (Record, error) {
	stored, err := tx.Get(privacyModule, key)
	if err != nil || stored["state"] != state {
		return nil, forbidden
	}
	for k, v := range scope {
		if stored[k] != v {
			return nil, forbidden
		}
	}
	return stored, nil
}

// Fulfillment and the ordinary find, update or delete share one transaction.
// A rejected write, failed validation or hold rolls back consumption too.
func (a Service) fulfillPrivacy(tx Tx, q Request) error {
	scope, err := a.privacyContext(tx, q)
	if err != nil {
		return err
	}
	key := q.PrivacyRequest
	ticket, err := privacyCase(tx, key, "approved", scope)
	if err != nil || !instant(ticket, "expires").After(time.Now()) {
		return forbidden
	}
	actor := q.Actor["userId"]
	if q.Route.Action == "find" {
		if ticket["kind"] != "access" || actor != ticket["subject"] {
			return forbidden
		}
	} else {
		if actor == ticket["subject"] || actor == ticket["reviewer"] || len(q.Items) != 1 {
			return forbidden
		}
		if q.Route.Action == "delete" {
			if ticket["kind"] != "erasure" || scope["archived"] != true {
				return forbidden
			}
		} else {
			if ticket["kind"] != "correction" {
				return forbidden
			}
			if _, ok := q.Items[0][text(ticket, "field")]; !ok {
				return forbidden
			}
			for k := range q.Items[0] {
				if k != "version" && k != ticket["field"] {
					return forbidden
				}
			}
		}
	}
	ticket["state"], ticket["version"] = "fulfilled", 3
	if err := tx.Save(privacyModule, key, 3, ticket); err != nil {
		return err
	}
	return privacyAudit(tx, q, key, "PRIVACY_FULFILLED", "", 3)
}

func recordConsent(tx Tx, q Request, input, scope Record) (Record, error) {
	notice, decision := text(input, "notice"), text(input, "decision")
	if len(input) != 3 || !schema.ValidNotice(notice) || !slices.Contains([]string{"grant", "withdraw"}, decision) {
		return nil, bad("Invalid consent")
	}
	key := consentKey(q.Actor, q.Module.Key, q.ID, scope["subject"])
	old, err := tx.Get(privacyModule, key)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return nil, err
	}
	version := revision(old["version"])
	if input["version"] != float64(version) && input["version"] != version {
		return nil, ErrConflict
	}
	state, event := "granted", "CONSENT_GRANTED"
	if decision == "withdraw" {
		if old["state"] != "granted" || old["notice"] != notice {
			return nil, ErrConflict
		}
		state, event = "withdrawn", "CONSENT_WITHDRAWN"
	} else if scope["archived"] == true {
		return nil, forbidden
	}
	version++
	scope["notice"], scope["state"], scope["version"] = notice, state, version
	if err := tx.Save(privacyModule, key, version, scope); err != nil {
		return nil, err
	}
	return Record{"version": version, "state": state}, privacyAudit(tx, q, key, event, notice, version)
}

func consentKey(actor Record, module, id string, subject any) string {
	return Tag([]any{"consent", actor["tenantId"], actor["purpose"], module, id, subject})
}

// Resolve consent from this transaction before invoking a hook. Nested writes
// enter through the same method, without copying authority to their inputs.
func checkConsent(tx Tx, m Module, id string, actor, row Record, notice string) error {
	subject := text(row, m.PrivacySubject)
	if subject == "" || text(actor, "tenantId") == "" || text(actor, "purpose") == "" {
		return forbidden
	}
	key := consentKey(actor, m.Key, id, subject)
	entry, err := tx.Get(privacyModule, key)
	if err != nil || entry["state"] != "granted" || entry["notice"] != notice {
		return forbidden
	}
	return nil
}
