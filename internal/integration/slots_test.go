package integration

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestDeliverySlots(t *testing.T) {
	raw, err := os.ReadFile("../../tests/fixtures/service-links.json")
	if err != nil {
		t.Fatal(err)
	}
	var sample struct {
		Integrations []map[string]any `json:"integrations"`
	}
	if err = json.Unmarshal(raw, &sample); err != nil {
		t.Fatal(err)
	}
	link := sample.Integrations[0]
	parse := func(at any) (Contracts, error) {
		link["deliverAt"] = at
		b, _ := json.Marshal(map[string]any{"version": 1, "service": "orders", "integrations": []any{link}})
		return ParseContracts(b)
	}
	now := time.Date(2028, 2, 29, 20, 7, 0, 0, time.UTC)
	for at, after := range map[string]time.Duration{"minute": time.Minute, "hour": 53 * time.Minute, "20:07": 24 * time.Hour, "21:07": time.Hour} {
		c, err := parse(at)
		if err != nil {
			t.Fatal(err)
		}
		if due := c.Integrations[0].FirstSlot(now.In(time.FixedZone("local", 10800))); due != now.Add(after).UnixMilli() {
			t.Errorf("%s: %d", at, due)
		}
	}
	for _, at := range []any{"", nil, 0, "24:00", "23:60", "1:09", "hour\n", "*/5 * * * *"} {
		if _, err := parse(at); err == nil {
			t.Errorf("accepted %v", at)
		}
	}
	link["protocol"] = "rest"
	link["topic"] = ""
	if _, err := parse("hour"); err == nil {
		t.Fatal("scheduled REST")
	}
}
