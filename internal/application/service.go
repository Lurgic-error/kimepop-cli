// Package application implements the use cases behind generated modules.
// It knows only domain declarations and transaction interfaces.
package application

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type Problem struct{ Code, Message, Field string }

func invalidField(field, message string) error {
	return Problem{Code: "VALIDATION_ERROR", Message: message, Field: field}
}

func (p Problem) Error() string { return p.Message }

var errPreview = errors.New("validation rollback")

var forbidden = Problem{Code: "AUTHORIZATION_ERROR", Message: "Permission denied"}

func bad(s string) error  { return Problem{Code: "VALIDATION_ERROR", Message: s} }
func rule(s string) error { return Problem{Code: "BUSINESS_RULE_ERROR", Message: s} }

type Service struct {
	documents   DocumentVerifier
	delegation  *Mandate
	recordClock func() time.Time
	recordID    func() string
	resolve     func(Module, Record, string, string) bool
	repo        Repository
	modules     []Module
	contextual  map[int]Module
	auth        Auth
	depth       int
	grants      []string
	liveSession bool
	expiry      *ExpiryCall
}

func New(repo Repository, modules []Module, auth Auth) Service {
	scoped := slices.Clone(modules)
	var contextual map[int]Module
	for i, m := range scoped {
		if m.ContextPolicy != nil {
			if contextual == nil {
				contextual = map[int]Module{}
			}
			contextual[i] = m
		}
		scoped[i] = scopedModule(m)
	}
	return Service{repo: repo, modules: scoped, contextual: contextual, auth: auth}
}

// WithRecordSources returns a separate service for deterministic record
// writes and audits. It never substitutes credentials, session secrets,
// authentication clocks or delivery identifiers.
func (a Service) WithRecordSources(clock func() time.Time, id func() string) Service {
	a.recordClock, a.recordID = clock, id
	return a
}
func (a Service) recordTime() time.Time {
	if a.recordClock != nil {
		return a.recordClock().UTC()
	}
	return time.Now().UTC()
}

type Parameters map[string][]string

func (p Parameters) Get(k string) string {
	if len(p[k]) > 0 {
		return p[k][0]
	}
	return ""
}

type ReplicaReader interface {
	ReplicaRead(context.Context, func(Reader) error) error
}

type QueryStats struct {
	Reads, Slow, Repeated, Replica uint64
	Elapsed                        time.Duration
}

type Request struct {
	Expiry                           *ExpiryCall
	Delegation                       *Mandate
	ActionHints                      bool
	PrivacyRequest                   string
	Patch                            []Record
	Merge                            bool
	IdempotencyKey, Match, NoneMatch string
	ExportAfter                      string
	Consistency                      string
	Attachment                       Attachment
	UploadParentVersion              uint64 // Zero means no precondition was supplied.
	Module                           Module
	Route                            schema.Route
	ID                               string
	Actor                            Record
	Grants                           []string
	LiveSession                      bool
	Items                            []Record
	Query                            Parameters
	// OmitTotal stops a list after the first visible row beyond the requested page.
	OmitTotal bool
	// LegacyPagination preserves fractional page metadata for imported services.
	LegacyPagination bool
	// OrderedBatch keeps the order of one imported bulk insert under createdAt sorting.
	OrderedBatch bool
}

// Execute receives a validated route with an authenticated actor. A bulk
// command, including nested calls, is one unit of work.
func (a Service) Execute(ctx context.Context, req Request) (any, Record, error) {
	// Bind nested reads and hooks to this request. Never mutate the registry shared by concurrent calls.
	if len(a.contextual) > 0 {
		a.modules = slices.Clone(a.modules)
		for i, original := range a.contextual {
			a.modules[i] = scopedModule(original, req.Grants...)
		}
	}
	req.Module = scopedModule(req.Module, req.Grants...)
	m, r := req.Module, req.Route
	if m.QueryPolicy != nil && (m.CustomActions[r.Action].Builtin == "records" || r.Action == "list" || r.Action == "summary" || r.Action == "export" || r.Action == "lookup" || r.Action == "find") {
		timeout := m.QueryPolicy.TimeoutMs
		if timeout == 0 {
			timeout = 5000
		}
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, time.Duration(timeout)*time.Millisecond)
		defer cancel()
	}
	if req.PrivacyRequest != "" && (m.PrivacySubject == "" || req.Consistency == "eventual" || req.IdempotencyKey != "" || r.Bulk || req.Merge || len(req.Patch) > 0 || len(req.Query) > 0 || !slices.Contains([]string{"find", "update", "delete"}, r.Action)) {
		return nil, nil, bad("Invalid privacy fulfillment")
	}
	preview := m.ValidateCreate && r.Action == "validateCreate"
	if preview {
		r.Action = "create"
	}
	a.grants = req.Grants
	a.liveSession = req.LiveSession
	a.expiry = req.Expiry
	a.delegation = req.Delegation
	a.resolve = func(target Module, actor Record, contract, id string) bool {
		if target.ResolveReference == nil || id == "" || len(id) > 256 {
			return false
		}
		bounded, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		return target.ResolveReference(bounded, detached(actor), contract, id) && bounded.Err() == nil
	}
	var data any
	var meta Record
	if req.Consistency != "" && req.Consistency != "strong" {
		replica, ok := a.repo.(ReplicaReader)
		if !ok || req.Consistency != "eventual" || !m.ReplicaReads || m.AuditReads || m.IAM || req.Query["expand"] != nil || !slices.Contains([]string{"list", "lookup", "find"}, r.Action) {
			return nil, nil, bad("Unsupported read consistency")
		}
		err := replica.ReplicaRead(ctx, func(reader Reader) error {
			var err error
			data, meta, err = read(reader, req)
			return err
		})
		if err != nil {
			return nil, nil, err
		}
		return data, meta, nil
	}
	if r.Bulk && (req.Match != "" || req.NoneMatch != "") {
		return nil, nil, bad("Use individual versions for bulk writes")
	}
	execute := func(tx Tx) error {
		var err error
		if m.PrivacySubject != "" && slices.Contains([]string{"privacyRequest", "privacyReview", "consent"}, r.Action) {
			data, err = a.managePrivacy(tx, req)
			return err
		}
		if req.PrivacyRequest != "" {
			if err := a.fulfillPrivacy(tx, req); err != nil {
				return err
			}
		}
		if m.AuditTrail && (r.Action == "auditHistory" || r.Action == "auditExport") {
			data, err = a.history(tx, req)
			return err
		}
		if m.FileAction(r.Action) || m.ExportAction(r.Action) {
			if text(req.Actor, "userId") == "" || !a.auth.Allows(req.Actor, req.Grants, r.Permission) {
				return forbidden
			}
			if m.FileAction(r.Action) {
				data, err = a.file(tx, req)
			} else {
				data, meta, err = a.export(tx, req)
			}
			return err
		}
		if action, ok := m.CustomActions[r.Action]; ok && action.Target != "record" {
			if len(req.Items) != 1 {
				return bad("Invalid action input")
			}
			out, err := a.runAction(tx, m, r, nil, detached(req.Items[0]), req.Actor)
			if err != nil {
				return err
			}
			data, meta = out.Data, out.Meta
			return nil
		}
		if r.Action == "summary" && m.QueryPolicy != nil && m.QueryPolicy.Summary {
			data, err = a.summary(tx, req)
			return err
		}
		if r.Action == "list" || r.Action == "find" || r.Action == "lookup" {
			if req.ActionHints {
				data, err = a.available(tx, req)
			} else {
				data, meta, err = a.readRelations(tx, req)
			}
			if err == nil && m.AuditReads {
				err = tx.Audit(Event{Module: m.Key, ID: req.ID, Actor: req.Actor, EventName: m.Prefix + "_READ", OccurredAt: time.Now().UTC().Format(time.RFC3339Nano), Metadata: Record{"action": r.Action}})
			}
			return err
		}
		if r.Action == "changeStatus" && len(req.Items) == 1 && a.auth.Authority == nil && len(m.ManagedStatuses) > 0 {
			if status := text(req.Items[0], "status"); slices.Contains(m.ManagedStatuses, status) {
				return validateStatus(m, status)
			}
		}
		if len(req.Items) == 0 || len(req.Items) > 100 {
			return bad("Invalid item count")
		}
		var batch *eventTransaction
		if r.Bulk && r.Action == "create" {
			// Prefetch can wrap the transaction to cache reference checks.
			batch = tx.(*eventTransaction)
			for _, item := range req.Items {
				for name, field := range m.Fields {
					if field.Type == "ref" && !field.Internal && !validReferenceShape(field, item[name]) {
						return invalidField(name, name+" must be a string id.")
					}
				}
			}
			tx, err = a.prefetch(tx, m, req.Items)
			if err != nil {
				return err
			}
		}
		writer := a
		if req.OrderedBatch && r.Bulk && r.Action == "create" && !m.Enterprise && !m.IAM && a.recordClock == nil && a.recordID == nil {
			// One instant for the atomic batch. Repositories use ascending ID
			// as the final tie-breaker, so assign random IDs in that order.
			when := a.recordTime()
			ids := make([]string, len(req.Items))
			for i := range ids {
				ids[i] = rand.Text()
			}
			slices.Sort(ids)
			writer = a.WithRecordSources(func() time.Time { return when }, func() string {
				id := ids[0]
				ids = ids[1:]
				return id
			})
		}
		var results []Record
		for index, body := range req.Items {
			if body == nil {
				return bad("Expected object")
			}
			body = detached(body)
			id := req.ID
			if r.Bulk && r.Action != "create" {
				id = text(body, m.ID)
				if id == "" {
					return bad("Missing " + m.ID)
				}
				delete(body, m.ID)
			}
			if r.Action != "create" && (m.RequireVersion || req.Match != "" || req.NoneMatch != "" || req.Merge || len(req.Patch) > 0) {
				current, err := tx.Get(m.Key, id)
				if err != nil {
					return err
				}
				if !m.Authorize(req.Actor, r.Action, current) {
					return forbidden
				}
				if m.RequireVersion && req.Match == "" && revision(body["version"]) == 0 {
					return Problem{Code: "PRECONDITION_REQUIRED", Message: "Supply If-Match or a record version"}
				}
				if req.Merge {
					for k, v := range body {
						if !m.Fields[k].Public() || m.Fields[k].Locked() {
							return bad("Invalid merge field")
						}
						body[k] = mergePatch(current[k], v)
					}
				}
				if len(req.Patch) > 0 {
					body, err = patchFields(m, current, req.Patch)
					if err != nil {
						return err
					}
				}
				tag := a.auth.ResponseTag(m.Key, req.Actor, req.Grants, presentation(m, current, false, req.Grants))
				if req.Match != "" && !Matches(req.Match, tag, false) || Matches(req.NoneMatch, tag, true) {
					return Problem{Code: "PRECONDITION_FAILED", Message: "Record precondition failed"}
				}
			}
			result, err := writer.write(tx, m, r, req.Actor, id, body, &meta)
			if err != nil {
				var issue Problem
				if r.Bulk && r.Action == "create" && errors.As(err, &issue) && issue.Code == "BUSINESS_RULE_ERROR" && m.Fields[issue.Field].Type == "ref" {
					issue.Message += fmt.Sprintf(" (item %d)", index)
					return issue
				}
				return err
			}
			results = append(results, result)
		}
		if preview {
			return errPreview
		}
		data = results[0]
		if r.Action == "delete" {
			data = Record{"deleted": true, "deletedCount": len(results)}
		} else if r.Bulk {
			data = results
			meta = Record{"count": len(results)}
			if r.Action == "create" {
				return batch.auditBulkCreate(m, Event{Module: m.Key, EventName: r.Event, Actor: req.Actor, Metadata: meta, OccurredAt: time.Now().UTC().Format(time.RFC3339Nano)}, results)
			}
		}
		return nil
	}
	err := a.transaction(ctx, func(tx Tx) error {
		data, meta = nil, nil
		return a.once(tx, req, func() error { return execute(tx) }, &data)
	})
	if preview && errors.Is(err, errPreview) {
		return Record{"valid": true}, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	return data, meta, nil
}
