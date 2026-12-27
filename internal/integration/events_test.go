package integration

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func eventContract() Contract {
	return Contract{Source: "urn:service:ledger", Type: "entry.recorded", Version: 1, Topic: "entries", Partition: "account", Fields: map[string]string{"account": "string", "amount": "integer"}, Required: []string{"account", "amount"}}
}
func TestEventContracts(t *testing.T) {
	c := eventContract()
	at := time.Now()
	e, err := c.Event("east", "evt1", at, []byte(`{"account":"ac1","amount":1}`))
	if err != nil || e.Key != "ac1" {
		t.Fatal(err)
	}
	data, err := json.Marshal(e)
	if err != nil || !strings.Contains(string(data), `"specversion":"1.0"`) {
		t.Fatal(err)
	}
	if _, err = c.Decode("east", data); err != nil {
		t.Fatal(err)
	}
	if _, err = c.Decode("west", data); err == nil {
		t.Fatal("foreign event")
	}
	for _, raw := range []string{`{"amount":1}`, `{"account":"x","amount":1.5}`, `{"account":"a","account":"b","amount":1}`, `{"account":"x","amount":5,"private":1}`} {
		if _, err = c.Event("east", "evt", at, []byte(raw)); err == nil {
			t.Fatal("invalid payload")
		}
	}
	next := eventContract()
	next.Version = 2
	next.Fields["region"] = "string"
	if !c.Compatible(next) {
		t.Fatal("optional field")
	}
	next.Required = append(next.Required, "region")
	if c.Compatible(next) {
		t.Fatal("breaking change")
	}
	doc, err := c.AsyncAPI()
	if err != nil || !json.Valid(doc) || !strings.Contains(string(doc), "entry.recorded.v1") || !strings.Contains(string(doc), "account") {
		t.Fatal(err)
	}
}
func TestDeliveryReconciliation(t *testing.T) {
	ctx := t.Context()
	c := eventContract()
	now := time.Now()
	e, err := c.Event("east", "event1", now, []byte(`{"account":"abc","amount":3}`))
	if err != nil {
		t.Fatal(err)
	}
	q := Route{Contract: c, Tenant: "east", Group: "index", Attempts: 2}
	if err = q.Enqueue(e); err != nil {
		t.Fatal(err)
	}
	if err = q.Enqueue(e); err != nil || q.Lag() != 1 {
		t.Fatal("duplicate")
	}
	unauthorized := Operator{Tenant: "west", Recover: true, User: "operator"}
	calls := 0
	send := func(_ context.Context, topic, group, key string, payload []byte) error {
		if topic != "entries" || group != "index" || key != "abc" {
			t.Fatal("routing")
		}
		if _, err := c.Decode("east", payload); err != nil {
			t.Fatal(err)
		}
		calls++
		if calls < 3 {
			return errors.New("unavailable")
		}
		return nil
	}
	for range 2 {
		if q.Deliver(ctx, "event1", send) == nil {
			t.Fatal("failed")
		}
	}
	if q.Lag() != 0 || len(q.DeadLetters()) != 1 || q.Replay(unauthorized, "event1") == nil {
		t.Fatal("dead letter")
	}
	if err := q.Replay(Operator{Tenant: "east", User: "person", Recover: true}, "event1"); err != nil {
		t.Fatal(err)
	}
	if err := q.Deliver(ctx, "event1", send); err != nil || q.Lag() != 0 || len(q.Missing(nil)) != 1 || len(q.Missing([]string{"event1"})) != 0 {
		t.Fatal("reconcile", err)
	}
	if err = q.Deliver(ctx, "event1", send); err != nil || calls != 3 {
		t.Fatal("redelivered")
	}
}
