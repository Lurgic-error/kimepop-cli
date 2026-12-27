package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Exercise the transactional application boundary. The HTTP and identity
// boundaries are covered separately by the generated service pair tests.
func TestWorkflowFanoutReplay(t *testing.T) {
	const owners, subjects, fanout = 100, 10, 5
	type owner struct {
		engine  *serviceLinks
		modules map[string]Module
		execute func(*linkJournal, application.Request) (any, error)
	}
	ctx := t.Context()
	started := time.Now()
	services := map[string]owner{}
	service := func(i int) string { return fmt.Sprintf("service%d", i%owners) }
	configs := map[string]*integration.Contracts{}
	for i := range owners {
		configs[service(i)] = &integration.Contracts{Version: 1, Service: service(i)}
	}
	for i := range owners {
		for j := range subjects {
			for k := 1; k <= fanout; k++ {
				name := fmt.Sprintf("case%d", j)
				l := integration.Link{ID: fmt.Sprintf("issue-%d-%d-%d", i, j, k), Version: 1, Enabled: true, Source: service(i), Target: service(i + j*fanout + k),
					SourceModule: name, TargetModule: name, Method: "POST", Path: "/api/v1/" + name + "s", Permission: name + ":create", Topic: "case.approved", Protocol: "event", Trigger: "changeStatus", Transition: []string{"submitted", "approved"},
					TimeoutMS: 3000, Retries: 2, BackoffMS: 100, BreakerThreshold: 5, CooldownMS: 30000, Mappings: []integration.Mapping{{From: "code", To: "code", Required: true, Type: "string", Transform: "copy"}}}
				for _, n := range []string{l.Source, l.Target} {
					configs[n].Integrations = append(configs[n].Integrations, l)
				}
			}
		}
	}
	for name, config := range configs {
		raw, err := json.Marshal(config)
		if err != nil {
			t.Fatal(err)
		}
		cfg, err := integration.ParseContracts(raw)
		if err != nil {
			t.Fatal(err)
		}
		db, m, _ := linkedOrder(t, "changeStatus")
		engine := &serviceLinks{repo: db, cfg: cfg, active: map[string]integration.Link{}, incoming: map[string]integration.Link{}, wake: make(chan struct{}, 1)}
		for _, l := range cfg.Integrations {
			if l.Source == name {
				engine.active[l.ID] = l
			} else {
				engine.incoming[l.ID] = l
			}
		}
		modules := map[string]Module{}
		var all []Module
		for j := range subjects {
			m.Key = fmt.Sprintf("case%d", j)
			m.ID = m.Key + "Id"
			m.Prefix = fmt.Sprintf("CASE%d", j)
			m.Statuses = []string{"submitted", "approved"}
			m.InitialStatus = "submitted"
			m.Transitions = map[string][]string{"submitted": {"approved"}}
			m.WorkflowPolicy = &schema.WorkflowPolicy{Version: 1, Guards: []schema.WorkflowGuard{{From: "submitted", To: "approved", Independent: true, Reviewers: []schema.WorkflowReview{{Permission: "review:finance", Count: 2}}}}}
			modules[m.Key] = m
			all = append(all, m)
		}
		svc := application.New(db, all, Auth{})
		services[name] = owner{engine, modules, func(j *linkJournal, r application.Request) (any, error) {
			result, _, err := svc.Execute(application.WithDeliveryJournal(ctx, j), r)
			return result, err
		}}
	}
	create := schema.Route{Action: "create", Event: "CASE_CREATED"}
	seen := map[string]bool{}
	for name, source := range services {
		for key, m := range source.modules {
			j := &linkJournal{engine: source.engine, response: httptest.NewRecorder(), trace: integration.RandomHex(16)}
			for _, l := range source.engine.active {
				if l.SourceModule == key {
					j.sources = append(j.sources, l)
				}
			}
			result, err := source.execute(j, application.Request{Module: m, Route: create, Actor: Record{"userId": "maker"}, Items: []Record{{"code": name + "-" + key}}})
			if err != nil {
				t.Fatal(err)
			}
			id := result.(Record)[m.ID].(string)
			for vote, actor := range []string{"first", "second"} {
				_, err := source.execute(j, application.Request{Module: m, Route: schema.Route{Action: "changeStatus", Event: "CASE_STATUS_CHANGED"}, ID: id, Actor: Record{"userId": actor}, Grants: []string{"workflow:human", "review:finance"}, Items: []Record{{"status": "approved", "reason": "reviewed"}}})
				if err != nil || j.queued != vote*fanout {
					t.Fatalf("vote %d staged %d deliveries: %v", vote, j.queued, err)
				}
			}
		}
		groups := map[string]int{}
		for range subjects * fanout {
			task, err := source.engine.claim(ctx, "")
			if err != nil || task.ID == "" || seen[task.Link] {
				t.Fatalf("missing or repeated claim: %v", err)
			}
			seen[task.Link] = true
			groups[task.EventGroup]++
			sent := source.engine.active[task.Link]
			dest := services[sent.Target]
			l := dest.engine.incoming[task.Link]
			if binding(l) != task.Binding || l.CheckPayload(task.Payload) != nil || task.Payload["code"] != name+"-"+l.SourceModule {
				t.Fatal("contract or payload mismatch")
			}
			body, _ := json.Marshal(task.Payload)
			j := &linkJournal{engine: dest.engine, receive: l, trace: task.TraceID, response: httptest.NewRecorder(), id: task.ID, digest: linkDigest(string(body)), receipt: linkDigest(l.ID, "1", name, task.ID)}
			request := application.Request{Module: dest.modules[l.TargetModule], Route: create, Actor: Record{"userId": l.Principal()}, Grants: []string{l.Permission}, Items: []Record{task.Payload}}
			if _, err := dest.execute(j, request); err != nil {
				t.Fatal(err)
			}
			if _, err := dest.execute(j, request); !errors.Is(err, errReceived) {
				t.Fatalf("duplicate accepted or receipt lost: %v", err)
			}
			if err := source.engine.settle(ctx, task, integration.DeliveryResult{Status: 201, SpanID: integration.RandomHex(8)}, true, 0); err != nil {
				t.Fatal(err)
			}
		}
		if len(groups) != subjects {
			t.Fatal("events merged")
		}
		for key, n := range groups {
			if key == "" || n != fanout {
				t.Fatal("incorrect event group")
			}
		}
	}
	for _, s := range services {
		db := s.engine.repo.(*store.DB)
		if err := db.Transaction(ctx, func(tx Tx) error {
			for key := range s.modules {
				count := 0
				if err := tx.Visit(key, application.Query{}, func(row Record) bool { count++; return true }); err != nil {
					return err
				}
				if count != 1+fanout {
					return fmt.Errorf("%s has %d records", key, count)
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		if task, err := s.engine.claim(ctx, ""); err != nil || task.ID != "" {
			t.Fatal("queue not drained")
		}
	}
	t.Logf("%d owners, %d modules, %d approved effects and duplicate receipts in %s", owners, owners*subjects, len(seen), time.Since(started))
}
