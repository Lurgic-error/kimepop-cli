package application

import (
	"bytes"
	"log/slog"
	"slices"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestNodeEventHandlers(t *testing.T) {
	var seen []string
	m := Module{OnEvent: func(e Event) { seen = append(seen, e.EventName) }}
	m.Key = "invoice"
	m.Routes = []schema.Route{{Event: "INVOICE_CREATED"}, {Event: "INVOICE_ARCHIVED"}}
	if err := m.Subscribe("INVOICE_CREATE", func(Event) {}); err == nil {
		t.Error("unknown event accepted")
	}
	if err := m.Subscribe("INVOICE_CREATED", func(e Event) { seen = append(seen, "first"); e.Actor["userId"] = "forged"; panic("subscriber") }, func(e Event) { seen = append(seen, text(e.Actor, "userId")) }); err != nil {
		t.Fatal(err)
	}
	err := New(&memoryUnit{}, []Module{m}, Auth{}).transaction(t.Context(), func(tx Tx) error {
		for _, name := range []string{"INVOICE_CREATED", "INVOICE_ARCHIVED"} {
			if err := tx.Audit(Event{Module: m.Key, EventName: name, Actor: Record{"userId": "maker"}}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil || !slices.Equal(seen, []string{"INVOICE_CREATED", "first", "maker", "INVOICE_ARCHIVED"}) {
		t.Errorf("dispatch %v: %v", seen, err)
	}
}

func TestNodeCopyEventDeclarations(t *testing.T) {
	for _, mode := range []string{"", "snapshot", "sync"} {
		var m Module
		m.Prefix = "TEAM"
		m.Fields = map[string]schema.Field{"owner": {Type: "ref", To: "user", Mode: mode, Copy: map[string]string{"label": "name"}}}
		err := m.Subscribe("TEAM_COPIES_SYNCED", func(Event) {})
		if (err == nil) != (mode == "sync") {
			t.Errorf("incorrect copy event for mode %q", mode)
		}
	}
}

func TestCrossModuleSubscription(t *testing.T) {
	var seen []string
	var log bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&log, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	source := Module{}
	source.Key = "client"
	source.Routes = []schema.Route{{Event: "CLIENT_UPDATED"}, {Event: "CLIENT_CREATED"}}
	subscriber := Module{OnEvent: func(e Event) { seen = append(seen, "mw:"+e.EventName) }}
	subscriber.Key = "invoice"
	r := &subscriber
	if r.SubscribeFrom(source, "CLIENT_UPDATE", func(Event) {}) == nil {
		t.Fatal("misspelled source event")
	}
	check := func(e Event) {
		if e.ID != "c1" || e.Module != "client" || e.Actor != nil || e.Entity != nil || e.Metadata != nil {
			t.Error("foreign record exposed or identity lost")
		}
		seen = append(seen, "sync")
	}
	if err := r.SubscribeFrom(source, "CLIENT_UPDATED", func(Event) { seen = append(seen, "custom"); panic("private") }, check); err != nil {
		t.Fatal(err)
	}
	err := New(&memoryUnit{}, []Module{source, subscriber}, Auth{}).transaction(t.Context(), func(tx Tx) error {
		for _, name := range []string{"CLIENT_CREATED", "CLIENT_UPDATED"} {
			if err := tx.Audit(Event{Module: "client", EventName: name, ID: "c1", Actor: Record{"userId": "private"}, Entity: Record{"name": "private"}}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil || !slices.Equal(seen, []string{"mw:CLIENT_UPDATED", "custom", "sync"}) {
		t.Fatalf("dispatch %v err %v", seen, err)
	}
	if !strings.Contains(log.String(), "CLIENT_UPDATED") || strings.Contains(log.String(), "private") {
		t.Error("expected safe event name in failure log")
	}
}
