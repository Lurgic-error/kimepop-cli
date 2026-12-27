package dispatch

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestDispatchWebhookDelivery(t *testing.T) {
	now := time.Now().UTC()
	var ready, down, redirect atomic.Bool
	var delivered atomic.Int32
	k1, k2 := make([]byte, 32), make([]byte, 32)
	rand.Read(k1)
	rand.Read(k2)
	trusted := map[string][]byte{"first": k1, "next": k2}
	receiver := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/notify" || r.Method != "POST" {
			t.Error("untrusted path")
			return
		}
		raw, _ := io.ReadAll(r.Body)
		if !Verify(r.Header, raw, now, trusted) || Verify(r.Header, append(raw, 1), now, trusted) || Verify(r.Header, raw, now.Add(10*time.Minute), trusted) {
			t.Error("incorrect signature or time")
		}
		var data Envelope
		if json.Unmarshal(raw, &data) != nil || data.Version != 1 || data.Tenant != "east" {
			t.Error("bad contract")
		}
		if data.Name == "challenge" {
			if ready.Load() {
				w.Header().Set("X-Kimepop-Challenge", data.ID)
			}
			return
		}
		if data.Name != "approved" || data.Reference != "r1" || strings.Contains(string(raw), "secret") {
			t.Error("unexpected payload")
		}
		if redirect.Load() {
			w.Header().Set("Location", "/redirect")
			w.WriteHeader(307)
			return
		}
		if down.Load() {
			w.WriteHeader(503)
			return
		}
		delivered.Add(1)
		w.Header().Set("X-Receipt", "accepted")
	}))
	defer receiver.Close()
	target := receiver.URL + "/notify"
	producer := Publisher{Endpoints: []string{target}, Transport: receiver.Client().Transport, Key: k1, KeyID: "first", Timeout: time.Second}
	admin := Admin{Tenant: "east", ID: "operator", Manage: true}
	manager := Subscriptions{Tenant: "east", Attempts: 2, Delay: time.Minute}
	ctx := context.Background()
	if manager.Add(ctx, admin, "subscriber", target, []string{"approved"}, producer, now) == nil {
		t.Fatal("unverified endpoint")
	}
	ready.Store(true)
	if manager.Add(ctx, admin, "subscriber", target+"/other", []string{"approved"}, producer, now) == nil {
		t.Fatal("allowlist bypass")
	}
	if err := manager.Add(ctx, admin, "subscriber", target, []string{"approved"}, producer, now); err != nil {
		t.Fatal(err)
	}
	event := Envelope{Version: 1, Tenant: "east", ID: "evt1", Name: "ignored", Reference: "r1"}
	if n := manager.Enqueue(event, now); n != 0 {
		t.Fatal("wrong event")
	}
	event.Name = "approved"
	if n := manager.Enqueue(event, now); n != 1 {
		t.Fatal(n)
	}
	if n := manager.Enqueue(event, now); n != 0 {
		t.Fatal("duplicate")
	}
	delivery := manager.Pending(now)[0]
	bad := admin
	bad.Tenant = "other"
	if manager.Suspend(bad, "subscriber", true, now) == nil {
		t.Fatal("foreign administrator")
	}
	if err := manager.Suspend(admin, "subscriber", true, now); err != nil {
		t.Fatal(err)
	}
	if manager.Send(ctx, delivery, producer, now) == nil {
		t.Fatal("suspension")
	}
	if err := manager.Suspend(admin, "subscriber", false, now); err != nil {
		t.Fatal(err)
	}
	redirect.Store(true)
	if manager.Send(ctx, delivery, producer, now) == nil {
		t.Fatal("redirect")
	}
	if len(manager.Pending(now)) != 0 {
		t.Fatal("early retry")
	}
	redirect.Store(false)
	down.Store(true)
	if manager.Send(ctx, delivery, producer, now.Add(time.Minute)) == nil {
		t.Fatal("ignored failure")
	}
	if len(manager.Failures(admin)) != 1 || len(manager.Failures(bad)) > 0 {
		t.Fatal("quarantine access")
	}
	if manager.Replay(bad, delivery, now.Add(2*time.Minute)) == nil {
		t.Fatal("unprivileged replay")
	}
	if err := manager.Replay(admin, delivery, now.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	down.Store(false)
	producer.Key = k2
	producer.KeyID = "next"
	if err := manager.Send(ctx, delivery, producer, now.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	result := manager.Deliveries[delivery]
	if delivered.Load() != 1 || result.Receipt != "accepted" || len(result.History) < 5 || result.KeyID != "next" {
		t.Fatal(result)
	}
	data, _ := json.Marshal(manager)
	if bytes.Contains(data, k1) || bytes.Contains(data, k2) {
		t.Fatal("persisted signing key")
	}
}
func TestProviderGateway(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var message map[string]any
		if r.Header.Get("Idempotency-Key") != "message" || json.NewDecoder(r.Body).Decode(&message) != nil || message["recipient"] != "customer" || message["channel"] == "" || message["tenant"] != "east" {
			t.Error("wrong gateway message")
		}
		w.Header().Set("X-Receipt", "provider-ok")
	}))
	defer server.Close()
	key := make([]byte, 32)
	rand.Read(key)
	p := Publisher{Endpoints: []string{server.URL + "/gateway"}, Transport: server.Client().Transport, Key: key, KeyID: "active", Timeout: time.Second}
	for _, ch := range []string{"email", "sms", "push", "whatsapp", "webhook"} {
		sender := p.Gateway(server.URL+"/gateway", "east", ch)
		id, err := sender(t.Context(), Notice{Tenant: "east", Channel: ch, Recipient: "customer", ID: "message", Body: "hi"})
		if err != nil || id != "provider-ok" {
			t.Fatal(err)
		}
		if _, err = sender(t.Context(), Notice{Tenant: "west", Channel: ch, Recipient: "customer", ID: "message"}); err == nil {
			t.Fatal("gateway crossed scope")
		}
	}
}
