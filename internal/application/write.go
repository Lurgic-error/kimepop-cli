package application

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func (m Module) Label() string {
	if m.Entity == "" {
		return "Record"
	}
	return strings.ToUpper(m.Entity[:1]) + m.Entity[1:]
}

func validate(fields map[string]schema.Field, r Record) error {
	// Maps have no declaration order. Report scalar errors before array
	// errors, then choose a stable field name without sorting valid writes.
	var first string
	var failure error
	for k, f := range fields {
		if f.InputOnly {
			continue
		}
		if failure != nil {
			array := fields[first].Array
			if (!array && f.Array) || (array == f.Array && k >= first) {
				continue
			}
		}
		f.Required = f.RequiredFor(r)
		if err := f.Validate(r[k]); err != nil {
			first, failure = k, err
		}
	}
	if failure != nil {
		return invalidField(first, first+" "+failure.Error())
	}
	return nil
}

func defaults(fields map[string]schema.Field, r Record) {
	for k, f := range fields {
		if _, ok := r[k]; !ok && f.Default != nil {
			r[k] = f.Default
		}
	}
}

func (a Service) write(tx Tx, m Module, route schema.Route, actor Record, id string, input Record, meta *Record) (Record, error) {
	if strings.TrimSpace(text(actor, "userId")) == "" {
		return nil, Problem{Code: "AUTHENTICATION_ERROR", Message: "Authentication required."}
	}
	action := route.Action
	if m.Unarchive && action == "unarchive" {
		action = "restore"
	}
	now := a.recordTime().Format(time.RFC3339Nano)
	version := 1
	_, suppliedVersion := input["version"]
	var removal string
	var review reviewCommand
	var r, previous Record
	if action == "create" {
		if a.recordID != nil && !m.IAM {
			id = a.recordID()
			if strings.TrimSpace(id) == "" || strings.ContainsAny(id, "/\\?#\x00\r\n") {
				return nil, bad("Invalid generated identifier")
			}
		} else {
			id = rand.Text()
		}
		r = Record{m.ID: id, "isArchived": false, "createdAt": now, "createdBy": actor, "archiveReason": nil, "archivedAt": nil, "archivedBy": nil}
		if m.InitialStatus != "" {
			r["status"] = m.InitialStatus
		}
		defaults(m.Fields, r)
		for k, f := range m.Fields {
			if _, supplied := input[k]; supplied {
				continue
			}
			switch f.DynamicDefault {
			case "now":
				r[k] = now
			case "today":
				r[k] = now[:10]
			case "uuid":
				var b [16]byte
				rand.Read(b[:])
				b[6] = b[6]&15 | 64
				b[8] = b[8]&63 | 128
				r[k] = fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
			}
		}
		for key, f := range m.Fields {
			if _, ok := r[key]; !ok && f.Array && !f.Required && !f.InputOnly && !f.Internal {
				r[key] = []any{}
			}
		}
	} else {
		var err error
		previous, err = tx.Get(m.Key, id)
		if err != nil {
			return nil, err
		}
		if _, custom := m.CustomActions[action]; a.auth.Authority != nil && (custom || action == "changeStatus" || action == "delete") {
			if !independentReviewer(actor, previous) {
				return nil, forbidden
			}
		}
		if !m.Authorize(actor, action, previous) {
			return nil, forbidden
		}
		if action == "changeStatus" {
			review, err = parseReviewCommand(m, previous, input)
			if err != nil {
				return nil, err
			}
			if m.ReviewerClaim(text(previous, "status"), text(input, "status")) ||
				m.LifecycleDecision(text(previous, "status"), text(input, "status")) {
				req := Request{Module: m, Actor: actor, Grants: a.grants}
				if route.Bulk || !a.canRead(req, "find") || !a.canRead(req, action) || !m.Authorize(actor, "find", previous) {
					return nil, forbidden
				}
			}
		}
		if m.LockPublished && previous["status"] == "published" && action == "update" {
			return nil, rule("Unpublish before editing this record")
		}
		old := revision(previous["version"])
		if old == 0 {
			return nil, ErrConflict
		}
		if v, ok := input["version"]; ok {
			if revision(v) != old {
				return nil, ErrConflict
			}
			delete(input, "version")
		}
		version = old + 1
		r = maps.Clone(previous)
		meta, _ := previous["metadata"].(Record)
		r["metadata"] = maps.Clone(meta)
		if meta == nil {
			r["metadata"] = Record{}
		}
		if r["isArchived"] == true && action != "restore" && action != "delete" {
			if action == "update" {
				return nil, rule(m.Label() + " is archived and cannot be updated.")
			}
			return nil, ErrNotFound
		}
		if r["isArchived"] != true && action == "restore" {
			return nil, rule(m.Label() + " is not archived.")
		}
		if r["isArchived"] != true && action == "delete" && a.auth.Authority != nil {
			return nil, rule("Archive the record first")
		}
	}
	reason := ""
	var hook *ActionContext
	var start int
	switch action {
	case "create", "update":
		if action == "update" && len(input) == 0 {
			return nil, bad("No updatable fields supplied.")
		}
		for k, v := range input {
			f, ok := m.Fields[k]
			if action == "update" && k == "status" && len(m.Statuses) > 0 {
				message := "status cannot be changed here; it is set by the module's use cases."
				if slices.Contains(m.Actions, "changeStatus") {
					message = "status cannot be changed here; use PATCH " + recordPath(m) + "/status."
				}
				return nil, invalidField("status", message)
			}
			if f.Classification != "" && (f.WritePermission == "" || !slices.Contains(a.grants, f.WritePermission)) {
				return nil, forbidden
			}
			if !ok || f.Internal {
				if m.IAM {
					return nil, bad("Unknown or protected field.")
				}
				return nil, bad("Unknown or protected field " + k)
			}
			if action == "update" && f.Locked() {
				return nil, invalidField(k, k+" cannot be changed after creation.")
			}
			if f.Type == "secret" && v != nil {
				plain, ok := v.(string)
				if !ok || f.Validate(plain) != nil {
					return nil, invalidField(k, "Invalid secret length")
				}
				hash, err := identity.Hash(plain)
				if err != nil {
					return nil, invalidField(k, "Invalid secret")
				}
				v = hash
			}
			r[k] = normalize(f, v)
		}
		if action == "create" {
			var missing []string
			for name, f := range m.Fields {
				if !f.Required || f.Internal || f.Parent {
					continue
				}
				if value, ok := r[name]; !ok || value == "" {
					missing = append(missing, name)
				}
			}
			if len(missing) > 0 {
				slices.Sort(missing)
				return nil, invalidField(strings.Join(missing, ","), "Missing required field(s): "+strings.Join(missing, ", ")+".")
			}
			for name, f := range m.Fields {
				if !f.InputOnly {
					continue
				}
				if err := f.Validate(r[name]); err != nil {
					return nil, invalidField(name, name+" "+err.Error())
				}
				delete(r, name)
			}
		}
		if action == "create" && !m.Authorize(actor, action, r) {
			return nil, forbidden
		}
	case "archive", "restore", "changeStatus", "delete":
		// A distinct key prevents an old archive handler from accepting a
		// removal and silently discarding its intent. Both paths retain the
		// existing archive guards, optimistic revision and transaction.
		if _, requested := input["trashReason"]; requested && action == "archive" {
			if !m.SupportsTrash() || route.Bulk || !suppliedVersion || len(input) != 1 {
				return nil, bad("Move to trash requires an eligible record, its version and only a trash reason")
			}
			if _, exists := r["metadata"].(Record)["kimepopTrash"]; exists {
				return nil, ErrConflict
			}
			removal = "removed"
		}
		for k, v := range input {
			if k == "reason" || k == "trashReason" && removal == "removed" {
				var ok bool
				reason, ok = v.(string)
				if !ok {
					return nil, bad("Expected a reason string")
				}
				reason = strings.TrimSpace(reason)
			} else if k != "status" || action != "changeStatus" {
				return nil, bad("Unknown field " + k)
			}
		}
		switch action {
		case "delete":
			if reason == "" {
				message := "A reason is required to permanently delete a record."
				if route.Bulk {
					message = "A reason is required to permanently delete records."
				}
				return nil, invalidField("reason", message)
			}
		case "archive":
			if reason == "" {
				return nil, invalidField("reason", "An archive reason is required.")
			}
			r["isArchived"], r["archivedAt"], r["archivedBy"], r["archiveReason"] = true, now, actor, reason
			if removal == "removed" {
				r["metadata"].(Record)["kimepopTrash"] = version
			}
			if slices.Contains(m.Statuses, "archived") {
				r["status"] = "archived"
			}
		case "restore":
			if m.SoftDelete {
				attrs := r["metadata"].(Record)
				if marker, exists := attrs["kimepopTrash"]; exists {
					if revision(marker) != version-1 {
						return nil, ErrConflict
					}
					delete(attrs, "kimepopTrash")
					removal = "restored"
				}
			}
			r["isArchived"], r["archivedAt"], r["archivedBy"], r["archiveReason"] = false, nil, nil, nil
			if m.HasLifecycleDecisions() {
				prior, err := storedWorkflow(previous)
				if err != nil || prior.ArchiveStatus == "" || prior.ArchiveStatus == "archived" ||
					!slices.Contains(m.Statuses, prior.ArchiveStatus) ||
					prior.Receipt != nil && prior.Receipt.Status != prior.ArchiveStatus {
					return nil, ErrConflict
				}
				r["status"] = prior.ArchiveStatus
			} else if removal == "restored" && len(m.Statuses) > 0 {
				if !m.SupportsTrash() || !slices.Contains(m.Statuses, text(previous, "status")) {
					return nil, ErrConflict
				}
				r["status"] = previous["status"]
			} else if m.InitialStatus != "" {
				r["status"] = m.InitialStatus
			}
		case "changeStatus":
			s, _ := input["status"].(string)
			if err := validateStatus(m, s); err != nil {
				return nil, err
			}
			if err := transition(m, r, s); err != nil {
				return nil, err
			}
			if reason != "" && review.action == "" {
				r["metadata"].(Record)["lastStatusReason"] = reason
			}
		}
	default:
		if notice := m.CustomActions[action].ConsentNotice; notice != "" {
			if err := checkConsent(tx, m, id, actor, r, notice); err != nil {
				return nil, err
			}
		}
		start = queueStart(tx)
		var err error
		hook, err = a.runAction(tx, m, route, r, input, actor)
		if err != nil {
			return nil, err
		}
	}
	if _, custom := m.CustomActions[action]; custom {
		reason = text(input, "reason")
	}
	if m.IAM && m.Key == "users" && action == "create" {
		if err := a.auth.Accounts.password(text(input, "password"), nil); err != nil {
			return nil, err
		}
	}
	if m.IAM && m.Key == "users" && action != "create" && text(previous, "email") != text(r, "email") {
		delete(r, "emailVerifiedAt")
		clearTicket(r)
	}
	// Managed sessions must never revive when an administrator restores
	// an archived or suspended account.
	if a.auth.Accounts != nil && m.IAM && m.Key == "users" && (action == "archive" || action == "changeStatus" && r["status"] != "active") {
		r["credentialRevision"] = rand.Text()
		clearTicket(r)
		clearPasskeyChallenge(r)
		delete(r, "_kp_pending")
		delete(r, "_kp_assignments")
		q := AuthRequest{Actor: actor, Now: time.Now().UTC()}
		if _, err := q.revokeAll(tx, "userId", id, "account-inactive"); err != nil {
			return nil, err
		}
	}
	if err := prepareIdentity(m, action, r, input); err != nil {
		return nil, err
	}
	if action == "archive" || action == "delete" {
		if action == "delete" {
			// Deletion has no next status, so it bypasses enforceWorkflow.
			// Check before starting any cascading or unlinking writes.
			if m.WorkflowPolicy != nil {
				prior, err := storedWorkflow(previous)
				if err != nil || prior.Pending != nil {
					return nil, ErrConflict
				}
			}
			if err := a.dependents(tx, m.Key, id, actor, reason); err != nil {
				return nil, err
			}
		}
		if err := a.guard(tx, m.Key, id, action); err != nil {
			return nil, err
		}
	}
	if m.WorkflowPolicy != nil && action != "delete" {
		// Guards see derived values for the changes about to be saved.
		if len(m.Calculations) > 0 {
			if len(m.FormulaReferences()) > 0 {
				if err := a.resolveReferences(tx, m.Fields, previous, r, actor); err != nil {
					return nil, err
				}
			}
			if err := calculate(m, r); err != nil {
				return nil, err
			}
		}
		event, err := a.enforceWorkflow(m, previous, r, actor, input, action, reason, now, tx, review)
		if err != nil {
			return nil, err
		}
		if event != "" {
			route.Event = event
		}
	}
	if review.action == "" {
		if err := numberLifecycle(m, previous, r, action, reason); err != nil {
			return nil, err
		}
	}
	if action == "delete" {
		if m.Files {
			repo, err := fileStore(tx)
			if err != nil {
				return nil, err
			}
			files, err := repo.ListFiles(m.Key, id)
			if err != nil {
				return nil, err
			}
			if len(files) > 0 {
				return nil, rule("Remove attached files before deleting the record")
			}
		}
		if err := tx.Delete(m.Key, id, version-1); err != nil {
			return nil, err
		}
	} else {
		r["version"] = version
		if review.action == "" {
			r["lastModifiedAt"], r["lastModifiedBy"] = now, actor
		}
		if action == "create" {
			if err := assignNumbers(tx, m, r, now); err != nil {
				return nil, err
			}
		}
		if err := a.authorizeLinks(tx, m, actor, previous, r); err != nil {
			return nil, err
		}
		linked := len(m.Calculations) > 0 && len(m.FormulaReferences()) > 0
		if linked {

			if err := a.resolveReferences(tx, m.Fields, previous, r, actor); err != nil {
				return nil, err
			}
		}
		if err := calculate(m, r); err != nil {
			return nil, err
		}
		if err := validate(m.Fields, r); err != nil {
			return nil, err
		}
		for name, f := range m.Fields {
			if f.ExternalContract != "" && r[name] != nil && text(previous, name) != text(r, name) {
				if a.resolve == nil || !a.resolve(m, actor, f.ExternalContract, text(r, name)) {
					return nil, forbidden
				}
			}
		}
		if (len(m.AccessRules) > 0 || m.QueryPolicy != nil && len(m.QueryPolicy.Scope) > 0) && !m.Authorize(actor, action, r) {
			return nil, forbidden
		}
		if err := validateRules(m, previous, r); err != nil {
			return nil, err
		}
		if !linked {
			if err := a.resolveReferences(tx, m.Fields, previous, r, actor); err != nil {
				return nil, err
			}
		}
		if err := a.checkManaged(tx, m, actor, previous, r); err != nil {
			return nil, err
		}
		if err := checkRanges(tx, m, r); err != nil {
			return nil, err
		}
		if err := m.Validate(r); err != nil {
			return nil, rule(err.Error())
		}
		if review.action != "" {
			// A claim is only a revision of the pending decision. Recalculated
			// business facts used by guards do not become edits to the record.
			history := r["metadata"].(Record)["workflow"]
			r = maps.Clone(previous)
			attrs, _ := previous["metadata"].(Record)
			attrs = maps.Clone(attrs)
			if attrs == nil {
				attrs = Record{}
			}
			attrs["workflow"] = history
			r["metadata"], r["version"] = attrs, version
		}
		stored := r
		detachedVirtual := false
		for _, name := range m.Calculations {
			if m.Fields[name].Computed.Virtual {
				if !detachedVirtual {
					stored = maps.Clone(r)
					detachedVirtual = true
				}
				delete(stored, name)
			}
		}
		if err := tx.Save(m.Key, id, version, stored); err != nil {
			return nil, err
		}
	}
	if action != "delete" && action != "create" && review.action == "" {
		if err := a.syncCopies(tx, m.Key, id, r, actor); err != nil {
			return nil, err
		}
	}
	if route.Bulk && action == "create" {
		return public(m, r, false), nil
	}
	operation := action
	if _, custom := m.CustomActions[action]; custom {
		operation = "action:" + action
	}
	event := Event{Operation: operation, EventName: route.Event, Module: m.Key, ID: id, Version: version, Actor: actor, Reason: reason, OccurredAt: now}
	if action == "changeStatus" && m.WorkflowPolicy != nil {
		from, to := text(previous, "status"), text(r, "status")
		if name := m.WorkflowEvent(from, to); name != "" {
			history, err := storedWorkflow(r)
			entry := history.Receipt
			if err != nil || entry == nil || entry.ID == "" || entry.AuditEvent != name || entry.Revision != version ||
				entry.Reference != strings.TrimSpace(reason) || entry.From != from || entry.Status != to {
				return nil, ErrConflict
			}
			event.Metadata = Record{"workflowEvent": string(name), "workflowReceipt": entry.ID}
		}
	}
	if removal != "" {
		event.Metadata = Record{"trash": removal}
	}
	current := r
	if action == "delete" {
		current = nil
	}
	event = event.snapshots(m, previous, current)
	if hook != nil {
		if meta != nil {
			*meta = hook.Meta
		}
		event.Metadata = hook.Meta
		return public(m, r, false), a.publishAction(tx, m, event.classifyAdministration(m), hook, start)
	}
	return public(m, r, false), tx.Audit(event.classifyAdministration(m))
}

func transition(m Module, r Record, next string) error {
	current, _ := r["status"].(string)
	if current != next && m.Transitions != nil && !slices.Contains(m.Transitions[current], next) {
		allowed := strings.Join(m.Transitions[current], ", ")
		if allowed == "" {
			allowed = "(none)"
		}
		return Problem{Code: "BUSINESS_RULE_ERROR", Message: "Cannot change " + m.Label() + " status from " + current + " to " + next, Field: "allowed from " + current + ": " + allowed}
	}
	r["status"] = next
	return nil
}

// TypedValidator passes a detached, typed snapshot to the business rules.
// Request shape and field constraints have already been checked.
func TypedValidator[T any](validate func(T) error) func(Record) error {
	return func(record Record) error {
		raw, err := json.Marshal(record)
		if err != nil {
			return err
		}
		var entity T
		if err = json.Unmarshal(raw, &entity); err != nil {
			return err
		}
		return validate(entity)
	}
}

// Enterprise record decisions require a human independent of both the
// original maker and the most recent editor. Missing provenance fails closed.
func independentReviewer(actor, record Record) bool {
	if actor["principalType"] != "human" {
		return false
	}
	for _, k := range []string{"createdBy", "lastModifiedBy"} {
		author, _ := record[k].(Record)
		if id := text(author, "userId"); id == "" || id == text(actor, "userId") {
			return false
		}
	}
	return true
}

func recordPath(m Module) string {
	return strings.TrimPrefix(m.Path, "/api/v1") + "/:" + m.ID
}
func validateStatus(m Module, s string) error {
	if !slices.Contains(m.Statuses, s) {
		return invalidField("status", "status must be one of: "+strings.Join(m.Statuses, ", ")+".")
	}
	denied := func(msg string) error { return Problem{Code: "BUSINESS_RULE_ERROR", Field: "status", Message: msg} }
	if s == "archived" && slices.Contains(m.Actions, "archive") {
		return denied("archived is set by PATCH " + recordPath(m) + "/archive, not directly.")
	}
	if slices.Contains(m.ManagedStatuses, s) {
		for _, name := range slices.Sorted(maps.Keys(m.CustomActions)) {
			if slices.Contains(m.CustomActions[name].To, s) {
				return denied(s + " is set by the " + name + " action, not directly.")
			}
		}
		return denied(s + " is set by a business action, not directly.")
	}
	return nil
}
