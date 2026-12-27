package integration

import (
	"testing"
	"time"
)

func TestChoreography(t *testing.T) {
	request := eventContract()
	response := Contract{Type: "inventory.reserved", Topic: "inventory", Source: "urn:service:stock", Fields: map[string]string{"account": "string", "cause": "string", "correlation": "string"}, Required: []string{"account", "cause", "correlation"}, Version: 1, Partition: "account"}
	now := time.Now()
	in, err := request.Event("east", "msg1", now, []byte(`{"account":"A","amount":1}`))
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	step := Reaction{Tenant: "east", Incoming: request, Outgoing: response, Receipts: map[string]Event{}}
	handle := func(e Event) (map[string]any, error) { calls++; return map[string]any{"account": "A"}, nil }
	out, err := step.React(in, "msg2", now, handle)
	if err != nil || out.Type != "inventory.reserved.v1" || string(out.Data) != `{"account":"A","cause":"msg1","correlation":"msg1"}` {
		t.Fatal(out, err)
	}
	if duplicate, err := step.React(in, "msg3", now, handle); err != nil || duplicate.ID != "msg2" || calls != 1 {
		t.Fatal("not idempotent")
	}
	in.Tenant = "west"
	if _, err = step.React(in, "msg4", now, handle); err == nil || calls != 1 {
		t.Fatal("tenant")
	}
}
