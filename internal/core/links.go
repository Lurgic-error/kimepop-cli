package core

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/telemetry"
)

const (
	linkEffects  = "_kp_link_effects"
	linkReceipts = "_kp_link_receipts"
	linkOutbox   = "_kp_link_outbox"
	linkDead     = "_kp_link_dead"
	linkMetrics  = "_kp_link_metrics"
)

var errReceived = errors.New("delivery already committed")

type serviceLinks struct {
	repo       Repository
	cfg        integration.Contracts
	incoming   map[string]integration.Link
	outgoing   map[string][]integration.Link
	active     map[string]integration.Link
	wake       chan struct{}
	stop, done chan struct{}
	once       sync.Once
	inflight   sync.WaitGroup
}

func linkDigest(parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(sum[:])
}

func mountLinks(mux *http.ServeMux, repo Repository, modules []Module, prefix string) *serviceLinks {
	const contractFile = "integrations/contracts.json"
	info, err := os.Lstat(contractFile)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 32<<20 {
		panic("cannot read service integration contracts")
	}
	raw, err := os.ReadFile(contractFile)
	if err != nil || schema.CheckJSON(raw) != nil {
		panic("invalid service integration contracts")
	}
	cfg, err := integration.ParseContracts(raw)
	if err != nil {
		panic("invalid service integration bindings")
	}
	engine := &serviceLinks{repo: repo, cfg: cfg, incoming: map[string]integration.Link{}, outgoing: map[string][]integration.Link{}, active: map[string]integration.Link{}, wake: make(chan struct{}, 1)}
	catalogue := map[string]Module{}
	for _, m := range modules {
		catalogue[m.Key] = m
	}
	for _, l := range cfg.Integrations {
		if !l.Enabled {
			continue
		}
		if l.Source == cfg.Service {
			m := catalogue[l.SourceModule]
			found := false
			for _, r := range m.Routes {
				action, command := strings.CutPrefix(l.Trigger, "action:")
				_, declared := m.CustomActions[action]
				if r.Action == action && command == declared && !r.Bulk {
					found = true
				}
			}
			if edge := l.Transition; edge != nil && !slices.Contains(m.Transitions[edge[0]], edge[1]) {
				panic("unknown integration transition")
			}
			if l.Synchronize && !slices.ContainsFunc(m.Routes, func(r schema.Route) bool { return r.Action == "update" && !r.Bulk }) {
				panic("snapshot source requires updates")
			}
			if m.IAM || !found {
				panic("unknown integration trigger")
			}
			for _, field := range l.Mappings {
				f, ok := m.Fields[field.From]
				if field.From != m.ID && (!ok || !f.Public() || f.ReadPermission != "" || f.Array) {
					panic("integration requires public scalar source fields")
				}
			}
			engine.outgoing[m.Key] = append(engine.outgoing[m.Key], l)
			engine.active[l.ID] = l
		} else if l.Target == cfg.Service {
			if l.ExternalWebhook {
				continue
			}
			m := catalogue[l.TargetModule]
			found := false
			for _, r := range m.Routes {
				if r.Action == "create" && !r.Bulk && r.Method == l.Method && routePath(prefix, r.Path) == l.Path && r.Permission == l.Permission {
					found = true
				}
			}
			if m.IAM || !found {
				panic("integration target does not match the generated create route and permission")
			}
			for _, field := range l.Mappings {
				f, ok := m.Fields[field.To]
				if !ok || !f.Public() || f.WritePermission != "" || f.Array || f.Computed != nil {
					panic("integration requires writable public target fields")
				}
			}
			if l.Synchronize {
				for key, kind := range map[string]string{"sourceStream": "string", "sourceSequence": "integer"} {
					f := m.Fields[key]
					if f.Type != kind || !f.Public() || f.Array || f.WritePermission != "" || f.ReadPermission != "" || f.Computed != nil || f.Unique {
						panic("snapshot receiver requires public sourceStream and sourceSequence fields")
					}
				}
			}
			engine.incoming[l.ID] = l
		} else {
			panic("unexpected service in integration contracts")
		}
	}
	mux.HandleFunc("GET /_kimepop/integrations", engine.monitor)
	mux.HandleFunc("POST /_kimepop/integrations/redrive", engine.redrive)
	mux.HandleFunc("GET /_kimepop/integrations/redrive/{request}", engine.redrive)
	return engine
}

// A link runs only after existing authentication and route authorization.
// Read tenant binding from verified claims, even when it was intentionally
// omitted from the (smaller) business actor snapshot.
func linkScope(auth Auth, r *http.Request, caller access) (string, string, error) {
	return checkedScope(auth, r, caller, "")
}

// checkedScope checks original signed claims too, including attributes omitted
// by a module's public actor projection.
func checkedScope(auth Auth, r *http.Request, caller access, issuingPurpose string) (string, string, error) {
	claims := caller.actor
	if !auth.Dev {
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		var err error
		if auth.Authority != nil {
			claims, _, err = auth.Authority.VerifyContext(r.Context(), token)
		} else {
			claims, _, err = auth.Tokens().Verify(token)
		}
		if err != nil || claims["userId"] != caller.actor["userId"] {
			return "", "", forbidden
		}
		if id, ok := claims["userId"].(string); ok && strings.HasPrefix(id, "service:") {
			if sub, exists := claims["sub"]; exists && sub != id {
				return "", "", forbidden
			}
			if kind, exists := claims["principalType"]; exists && kind != "service" {
				return "", "", forbidden
			}
		}
	}
	value := func(keys ...string) (string, error) {
		result := ""
		seen := false
		for _, key := range keys {
			for _, row := range []Record{claims, caller.actor} {
				raw, exists := row[key]
				if !exists {
					continue
				}
				text, ok := raw.(string)
				if !ok || seen && result != text {
					return "", forbidden
				}
				seen = true
				result = text
			}
		}
		return result, nil
	}
	if issuingPurpose != "" {
		kind, err := value("principalType")
		if err != nil || kind != "" && kind != "human" {
			return "", "", forbidden
		}
		purpose, err := value(purposeClaims...)
		if err != nil || purpose != "" && purpose != issuingPurpose {
			return "", "", forbidden
		}
	}
	tenant, err := value(tenantClaims...)
	if err != nil {
		return "", "", err
	}
	if id, _ := caller.actor["userId"].(string); strings.HasPrefix(id, "service:") {
		// A signed machine identity cannot select a purpose or tenant that
		// differs from the receiving service's trusted deployment.
		purpose, err := value(purposeClaims...)
		expectedTenant := os.Getenv("TENANT_ID")
		if err != nil || purpose != os.Getenv("SERVICE_PURPOSE") || expectedTenant != "" && tenant != expectedTenant {
			return "", "", forbidden
		}
	}
	organization, err := value("organizationId", "organization", "orgId", "organization_id", "org_id")
	return tenant, organization, err
}

type linkJournal struct {
	stream                     string
	sequence                   int
	engine                     *serviceLinks
	response                   http.ResponseWriter
	sources                    []integration.Link
	receive                    integration.Link
	id, receipt, digest, trace string
	parentSpan                 string
	queued                     int
	first                      string
}

func (s *serviceLinks) bind(w http.ResponseWriter, r *http.Request, auth Auth, caller access, m Module, route schema.Route) (*http.Request, error) {
	marker := r.Header.Get("X-Kimepop-Integration")
	userID, _ := caller.actor["userId"].(string)
	// Retiring the last contract must not turn an unexpired service:<source>:<id>
	// credential into a general-purpose user credential.
	reserved := strings.HasPrefix(userID, "service:") && (s != nil || strings.Count(userID, ":") == 2)
	machine := reserved || len(r.Header.Values("X-Kimepop-Integration")) > 0
	if !machine && (s == nil || len(s.outgoing[m.Key]) == 0 || r.Method == "GET") {
		return r, nil
	}
	if s == nil {
		return nil, forbidden
	}
	tenant, org, err := linkScope(auth, r, caller)
	if err != nil {
		return nil, err
	}
	trace, parent := integration.TraceContext(strings.Join(r.Header.Values("traceparent"), ","))
	if current := telemetry.TraceID(r.Context()); current != "" && parent == "" {
		trace = current
	}
	job := &linkJournal{engine: s, response: w, trace: trace, parentSpan: parent}
	if !machine {
		for _, l := range s.outgoing[m.Key] {
			if l.AfterDelivery == "" && l.Allows(tenant, org) {
				job.sources = append(job.sources, l)
			}
		}
		if len(job.sources) == 0 {
			return r, nil
		}
	} else {
		l, ok := s.incoming[marker]
		if !ok || auth.Dev || userID != l.Principal() || len(caller.grants) != 1 || caller.grants[0] != l.Permission || route.Permission != l.Permission ||
			m.Key != l.TargetModule || route.Action != "create" || route.Bulk || r.Method != l.Method || r.URL.EscapedPath() != l.Path || r.URL.RawQuery != "" || !l.Allows(tenant, org) {
			return nil, forbidden
		}
		for _, name := range []string{"X-Kimepop-Integration", "X-Kimepop-Source", "X-Kimepop-Version", "X-Kimepop-Tenant", "X-Kimepop-Organization", "X-Kimepop-Topic", "X-Kimepop-Queue", "X-Kimepop-Stream", "X-Kimepop-Sequence", "Idempotency-Key", "traceparent"} {
			if len(r.Header.Values(name)) > 1 {
				return nil, forbidden
			}
		}
		bound := l.Tenant
		if bound == "" {
			bound = "default"
		}
		topic, queue := "", ""
		if l.Protocol == "queue" {
			queue = l.Topic
		}
		if l.Protocol == "event" {
			topic = l.Topic
		}
		if r.Header.Get("X-Kimepop-Source") != l.Source || r.Header.Get("X-Kimepop-Version") != strconv.Itoa(l.Version) || r.Header.Get("X-Kimepop-Tenant") != bound || r.Header.Get("X-Kimepop-Organization") != l.Organization || r.Header.Get("X-Kimepop-Topic") != topic || r.Header.Get("X-Kimepop-Queue") != queue {
			return nil, forbidden
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, (1<<20)+1))
		if err != nil || len(body) > 1<<20 {
			return nil, bad("Invalid integration message size")
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		var values Record
		job.id = r.Header.Get("Idempotency-Key")
		if !integration.ValidDeliveryID(job.id) || schema.CheckJSON(body) != nil || json.Unmarshal(body, &values) != nil || l.CheckPayload(values) != nil {
			return nil, bad("Check mapped fields and delivery ID")
		}
		normalized, _ := json.Marshal(values)
		job.digest = linkDigest(string(normalized))
		if err := job.readOrder(r, l); err != nil {
			return nil, err
		}
		if l.Ordered {
			job.digest = linkDigest(job.digest, job.stream, strconv.Itoa(job.sequence))
		}
		if l.Synchronize {
			// Metadata is supplied by the ordered envelope, never by mapped input.
			values["sourceStream"], values["sourceSequence"] = job.stream, job.sequence
			body, err = json.Marshal(values)
			if err != nil || len(body) > 1<<20 {
				return nil, bad("Invalid snapshot size")
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
			r.ContentLength = int64(len(body))
		}
		job.receipt = linkDigest(l.ID, strconv.Itoa(l.Version), l.Source, job.id)
		job.receive = l
		for _, next := range s.outgoing[m.Key] {
			if next.AfterDelivery == l.Reference() && next.Allows(tenant, org) {
				job.sources = append(job.sources, next)
			}
		}
	}
	return r.WithContext(application.WithDeliveryJournal(r.Context(), job)), nil
}

func (j *linkJournal) Check(tx Tx) error {
	j.queued = 0
	j.first = ""
	if j.receipt == "" {
		return nil
	}
	row, err := tx.Get(linkReceipts, j.receipt)
	if errors.Is(err, ErrNotFound) {
		return j.checkOrder(tx)
	}
	if err != nil {
		return err
	}
	if row["digest"] != j.digest {
		return ErrConflict
	}
	j.response.Header().Set("X-Kimepop-Receipt", j.id)
	return errReceived
}

func (j *linkJournal) Stage(tx Tx, events []Event) error {
	if j.receipt != "" {
		for _, event := range events {
			if event.Module != j.receive.TargetModule || event.Operation != "create" {
				continue
			}
			if err := tx.Save(linkReceipts, j.receipt, 1, Record{"digest": j.digest, "at": event.OccurredAt}); err != nil {
				return err
			}
			if err := j.engine.metrics(tx, j.receive, func(stats *linkStats) {
				stats.Received++
				stats.Trace = linkTrace{
					ID: j.receive.ID, TraceID: j.trace, SpanID: integration.RandomHex(8), ParentSpanID: j.parentSpan,
					Operation: "receive", Status: 201, At: event.OccurredAt, Attempt: 1,
				}
			}); err != nil {
				return err
			}
			// Stage only the acknowledged create in this same transaction.
			return j.enqueue(tx, []Event{event})
		}
		return forbidden
	}
	return j.enqueue(tx, events)
}

func (j *linkJournal) enqueue(tx Tx, events []Event) error {
	for _, event := range events {
		// Policy migrations and partial votes share the changeStatus route,
		// but must never issue a business command before the state changes.
		if event.Operation == "changeStatus" {
			before, _ := event.Previous["status"].(string)
			after, _ := event.Entity["status"].(string)
			if before == "" || after == "" || before == after {
				continue
			}
		}
		// A request trace can span several events. Group only the deliveries
		// of this one change, without exposing the record or audit identifier.
		var eventGroup string
		for _, l := range j.sources {
			if event.Module != l.SourceModule || event.Operation != l.Trigger && !(l.Synchronize && event.Operation == "update") {
				continue
			}
			if edge := l.Transition; edge != nil && (event.Previous["status"] != edge[0] || event.Entity["status"] != edge[1]) {
				continue
			}
			row := event.Entity
			if l.Trigger == "delete" {
				row = event.Previous
			}
			mapped, err := l.Map(row)
			if err != nil {
				return bad("Check required integration fields and types")
			}
			if eventGroup == "" {
				eventGroup = integration.RandomHex(16)
			}
			out := queuedLink{
				ID: linkDigest(l.ID, strconv.Itoa(l.Version), event.EventID), Link: l.ID,
				Binding: binding(l), TraceID: j.trace, EventGroup: eventGroup, Payload: mapped, Version: 1,
			}
			if l.Transition != nil {
				if err := j.bindEffect(tx, l, event.ID, &out); err != nil {
					return err
				}
			}
			if l.Ordered {
				if event.ID == "" {
					return ErrConflict
				}
				out.Stream = streamKey(l, event.ID)
				n, err := position(tx, out.Stream)
				if err != nil {
					return err
				}
				out.Sequence = n + 1
				if err := savePosition(tx, out.Stream, out.Sequence); err != nil {
					return err
				}
			}
			if l.Protocol == "rest" {
				// Give the immediate post-commit dispatch a short lead. A
				// restart before it runs leaves the durable worker a fallback.
				out.Next = time.Now().UnixMilli() + 3000
				j.first = out.ID
			} else {
				out.Next = l.FirstSlot(time.Now())
			}
			data, err := linkRecord(out)
			if err != nil {
				return err
			}
			if err = tx.Save(linkOutbox, out.ID, 1, data); err != nil {
				return err
			}
			if err = j.engine.metrics(tx, l, func(stats *linkStats) { stats.Pending++ }); err != nil {
				return err
			}
			j.queued++
		}
	}
	return nil
}

func (j *linkJournal) Committed() {
	if j.id != "" {
		j.response.Header().Set("X-Kimepop-Receipt", j.id)
	}
	if j.queued > 0 {
		state := "queued"
		if j.queued == 1 && j.first != "" {
			state = j.engine.immediate(j.first)
		}
		j.response.Header().Set("X-Kimepop-Delivery", state)
		select {
		case j.engine.wake <- struct{}{}:
		default:
		}
	}
}

func binding(l integration.Link) string {
	data, _ := json.Marshal(l)
	return linkDigest(string(data))
}
func linkRecord(v any) (Record, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var row Record
	err = json.Unmarshal(raw, &row)
	return row, err
}

func (s *serviceLinks) monitor(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !monitorAuthorized(r) {
		send(w, 401, Record{"success": false, "message": "Monitoring authorization required"})
		return
	}
	if r.URL.RawQuery != "" {
		s.deliveryPage(w, r)
		return
	}
	summary := []Record{}
	traces := []linkTrace{}
	deadLetters := []Record{}
	err := s.repo.Transaction(r.Context(), func(tx Tx) error {
		summary = summary[:0]
		traces = traces[:0]
		deadLetters = deadLetters[:0]
		for _, l := range s.cfg.Integrations {
			stats, err := readLinkStats(tx, l)
			if err != nil {
				return err
			}
			traces = append(traces, stats.History...)
			summary = append(summary, stats.summary(l, time.Now().UnixMilli()))
		}
		return tx.Visit(linkDead, Query{}, func(row Record) bool {
			id, _ := row["link"].(string)
			if l, ok := s.active[id]; ok && row["binding"] == binding(l) {
				deadLetters = append(deadLetters, Record{"id": id, "deliveryId": row["id"], "attempts": row["attempts"], "status": row["lastStatus"], "at": row["failedAt"]})
			}
			return len(deadLetters) < 64
		})
	})
	if err != nil {
		send(w, 503, Record{"success": false, "message": "Integration status unavailable"})
		return
	}
	sort.SliceStable(traces, func(i, j int) bool { return traces[i].At > traces[j].At })
	send(w, 200, Record{"service": s.cfg.Service, "integrations": summary, "traces": traces[:min(len(traces), 64)], "deadLetters": deadLetters, "deliveryPageSize": deliveryPageSize})
}

// A reserved effect can be reversed once, only for the same record, contract
// and mapped values. The private state never stores the row or its identifier.
func (j *linkJournal) bindEffect(tx Tx, l integration.Link, id string, task *queuedLink) error {
	original := l.Compensates
	if original == "" {
		for _, other := range j.sources {
			if other.Compensates == l.Reference() {
				original = l.Reference()
				break
			}
		}
		if original == "" {
			return nil
		}
	}
	if id == "" {
		return ErrConflict
	}
	task.Effect = linkDigest(original, id)
	data, err := json.Marshal(task.Payload)
	if err != nil {
		return err
	}
	digest := linkDigest(string(data))
	row, err := tx.Get(linkEffects, task.Effect)
	if l.Compensates == "" {
		if err == nil {
			return ErrConflict
		}
		if !errors.Is(err, ErrNotFound) {
			return err
		}
		return tx.Save(linkEffects, task.Effect, 1, Record{"state": "pending", "delivery": task.ID, "digest": digest})
	}
	if err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	if err != nil || row["state"] != "confirmed" || row["digest"] != digest {
		return ErrConflict
	}
	return tx.Save(linkEffects, task.Effect, 3, Record{"state": "reversing", "delivery": task.ID})
}

func settleEffect(tx Tx, l integration.Link, task queuedLink) error {
	row, err := tx.Get(linkEffects, task.Effect)
	if err != nil {
		return err
	}
	if row["delivery"] != task.ID {
		return ErrConflict
	}
	if l.Compensates != "" {
		if row["state"] != "reversing" {
			return ErrConflict
		}
		return tx.Delete(linkEffects, task.Effect, 3)
	}
	if row["state"] != "pending" {
		return ErrConflict
	}
	row["state"] = "confirmed"
	return tx.Save(linkEffects, task.Effect, 2, row)
}
