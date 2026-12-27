package dispatch

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestNotifications(t *testing.T) {
	now := time.Date(2026, 1, 1, 22, 30, 0, 0, time.UTC)
	channels := []string{"email", "sms", "push", "app", "webhook", "whatsapp"}
	s := Notices{Tenant: "east", Attempts: 2, Delay: time.Minute}
	audience := []Recipient{
		{Tenant: "east", ID: "alice", Roles: []string{"reader"}, Departments: []string{"north"}, Language: "sw", Muted: []string{"sms"}, Zone: "UTC", QuietFrom: 22, QuietTo: 6},
		{Tenant: "west", ID: "bob", Roles: []string{"reader"}, Departments: []string{"north"}},
		{Tenant: "east", ID: "carol", Roles: []string{"reader"}, Departments: []string{"south"}},
	}
	rule := NoticeRule{Event: "renewed", Role: "reader", Department: "north", Channels: channels, Text: map[string]string{"en": "Renewed {{number}} {{secret}}", "sw": "Habari {{number}} {{secret}}"}, Safe: []string{"number"}}
	event := Trigger{ID: "e1", Tenant: "east", Name: "renewed", Fields: map[string]string{"number": "REF1", "secret": "sensitive"}}
	if n, err := s.Plan(now, rule, event, audience); err != nil || n != 5 {
		t.Fatal(n, err)
	}
	if n, err := s.Plan(now, rule, event, audience); err != nil || n != 0 {
		t.Fatal("duplicate", err)
	}
	event.ID = "e2"
	rule.Mandatory = true
	if n, err := s.Plan(now, rule, event, audience); err != nil || n != 6 {
		t.Fatal(n, err)
	}
	if len(s.Due(now)) != 6 {
		t.Fatal("quiet hours")
	}
	event.ID = "e3"
	rule.Mandatory = false
	event.NotBefore = now.Add(14 * time.Hour)
	if n, err := s.Plan(now, rule, event, audience); err != nil || n != 5 {
		t.Fatal(n, err)
	}
	if len(s.Due(now.Add(9*time.Hour))) != 11 {
		t.Fatal("schedule")
	}
	seen := map[string]bool{}
	offline := func(context.Context, Notice) (string, error) { return "", errors.New("private provider error") }
	online := func(_ context.Context, n Notice) (string, error) {
		if !strings.Contains(n.Body, "Habari REF1") || strings.Contains(n.Body, "sensitive") || n.Recipient != "alice" {
			t.Fatal("unredacted or misdirected")
		}
		seen[n.Channel] = true
		return "receipt-" + n.ID, nil
	}
	for _, id := range s.Due(now) {
		if err := s.Deliver(t.Context(), now, id, []Sender{offline, online}); err != nil {
			t.Fatal(err)
		}
		if s.Deliver(t.Context(), now, id, []Sender{online}) == nil {
			t.Fatal("duplicate delivery")
		}
	}
	for _, ch := range channels {
		if ch != "app" && !seen[ch] {
			t.Fatal(ch)
		}
	}
	inbox := s.Inbox("east", "alice")
	if len(inbox) != 1 || len(s.Inbox("west", "alice")) != 0 {
		t.Fatal(inbox)
	}
	if s.Read("west", "alice", inbox[0].ID, now) == nil || s.Read("east", "other", inbox[0].ID, now) == nil {
		t.Fatal("receipt scope")
	}
	if s.Read("east", "alice", inbox[0].ID, now) != nil || s.Inbox("east", "alice")[0].ReadAt.IsZero() {
		t.Fatal("missing read receipt")
	}
	now = now.Add(9 * time.Hour)
	for _, id := range s.Due(now) {
		n := s.Items[id]
		if n.Channel != "email" {
			continue
		}
		if s.Deliver(t.Context(), now, id, []Sender{offline}) == nil {
			t.Fatal("failed provider")
		}
		if s.Items[id].Due != now.Add(time.Minute) {
			t.Fatal("retry time")
		}
		if s.Deliver(t.Context(), now.Add(time.Minute), id, []Sender{offline}) == nil || s.Items[id].State != "failed" || len(s.Items[id].History) != 3 {
			t.Fatal("failed queue")
		}
	}
}
func TestDigests(t *testing.T) {
	now := time.Now().UTC()
	s := Notices{Tenant: "east", Attempts: 2, Delay: time.Second}
	audience := []Recipient{{Tenant: "east", ID: "user"}}
	r := NoticeRule{Event: "note", Users: []string{"user"}, Channels: []string{"email"}, Text: map[string]string{"en": "Report {{value}}"}, Safe: []string{"value"}, Digest: time.Hour}
	for _, v := range []string{"a", "b", "b"} {
		_, err := s.Plan(now, r, Trigger{Tenant: "east", ID: v, Name: "note", Fields: map[string]string{"value": v}}, audience)
		if err != nil {
			t.Fatal(err)
		}
	}
	ids := s.Due(now.Add(time.Hour))
	if len(ids) != 1 || len(s.Due(now)) != 0 {
		t.Fatal("digest window", ids)
	}
	n := s.Items[ids[0]]
	if n.Body != "Report a\nReport b" {
		t.Fatal(n.Body)
	}
	if err := s.Deliver(t.Context(), now.Add(time.Hour), n.ID, []Sender{func(context.Context, Notice) (string, error) { return "id", nil }}); err != nil {
		t.Fatal(err)
	}
	if s.Receipt("east", n.ID, "bad", now.Add(time.Hour)) == nil || s.Receipt("east", n.ID, "id", now.Add(time.Hour)) != nil || s.Items[n.ID].State != "delivered" {
		t.Fatal("receipt mismatch")
	}
}
