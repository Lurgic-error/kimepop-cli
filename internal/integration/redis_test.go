//go:build assurance

package integration

import (
	"bytes"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestRemoteCache(t *testing.T) {
	if !strings.HasPrefix(os.Getenv("DOCKER_HOST"), "unix:///") || os.Getenv("DOCKER_CONTEXT") != "" {
		t.Fatal("require disposable local Docker")
	}
	for backend, image := range map[string]string{"redis": "redis:7.4-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe", "valkey": "valkey/valkey:8-alpine@sha256:bed06242130285d540e3ab29a3a4128b72a05aeef0753d89320d5c1bd9a3998f"} {
		t.Run(backend, func(t *testing.T) {
			ctx := t.Context()
			out, err := exec.CommandContext(ctx, "docker", "run", "--rm", "-d", "-p", "127.0.0.1::6379", image).Output()
			if err != nil {
				t.Fatal(err)
			}
			id := strings.TrimSpace(string(out))
			defer exec.Command("docker", "rm", "-f", id).Run()
			addr, err := exec.CommandContext(ctx, "docker", "port", id, "6379/tcp").Output()
			if err != nil {
				t.Fatal(err)
			}
			address := strings.TrimSpace(string(addr))
			host, _, err := net.SplitHostPort(address)
			if err != nil || host != "127.0.0.1" {
				t.Fatal("expected isolated port")
			}
			cache, err := OpenCache(backend, address, nil, "")
			if err != nil {
				t.Fatal(err)
			}
			defer cache.Close()

			var version string
			for range 30 {
				_, _, version, err = cache.Read(ctx, "kp:fixture", time.Now())
				if err == nil {
					break
				}
				time.Sleep(100 * time.Millisecond)
			}
			if err != nil {
				t.Fatal(err)
			}
			entry := Entry{Data: []byte("synthetic"), Until: time.Now().Add(time.Minute)}
			if err := cache.Write(ctx, "kp:fixture", version, entry, time.Minute); err != nil {
				t.Fatal(err)
			}
			found, ok, _, err := cache.Read(ctx, "kp:fixture", time.Now())
			if err != nil || !ok || !bytes.Equal(found.Data, entry.Data) {
				t.Fatal("read", err)
			}
			if err = cache.Drop(ctx, "kp:fixture"); err != nil {
				t.Fatal(err)
			}
			if err = cache.Write(ctx, "kp:fixture", version, entry, time.Minute); err != nil {
				t.Fatal(err)
			}
			if _, ok, _, err = cache.Read(ctx, "kp:fixture", time.Now()); err != nil || ok {
				t.Fatal("stale write", err)
			}

			contract := eventContract()
			event, err := contract.Event("east", "evt1", time.Now(), []byte(`{"account":"abc","amount":3}`))
			if err != nil {
				t.Fatal(err)
			}
			stream := cache.Stream(contract, "east", "orders", "one")
			if err = stream.Prepare(ctx); err != nil {
				t.Fatal(err)
			}
			route := Route{Contract: contract, Tenant: "east", Group: "orders", Attempts: 2}
			if err = route.Enqueue(event); err != nil {
				t.Fatal(err)
			}
			if err = route.Deliver(ctx, event.ID, stream.Send); err != nil {
				t.Fatal(err)
			}
			if n, err := stream.Lag(ctx); err != nil || n != 1 {
				t.Fatal(n, err)
			}
			if err = stream.Receive(ctx, func(Event) error { return ErrConflict }); err != ErrConflict {
				t.Fatal(err)
			}
			if n, err := stream.Lag(ctx); err != nil || n != 1 {
				t.Fatal(n, err)
			}
			if err = stream.Receive(ctx, func(in Event) error {
				if in.ID != event.ID {
					t.Fatal(in)
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if n, err := stream.Lag(ctx); err != nil || n != 0 {
				t.Fatal(n, err)
			}

			contract = Contract{Source: "urn:service:feed", Type: "feed.updated", Version: 1, Topic: "updates", Partition: "user", Fields: map[string]string{"user": "string", "channel": "string", "reference": "string"}, Required: []string{"user", "channel", "reference"}}
			event, err = contract.Event("east", "evt2", time.Now(), []byte(`{"user":"me","channel":"jobs","reference":"job3"}`))
			if err != nil {
				t.Fatal(err)
			}
			payload, _ := json.Marshal(event)
			replicas := []Stream{cache.Stream(contract, "east", "replica1", "one"), cache.Stream(contract, "east", "replica2", "one")}
			for _, replica := range replicas {
				if err := replica.Prepare(ctx); err != nil {
					t.Fatal(err)
				}
			}
			if err = replicas[0].Send(ctx, "updates", "replica1", event.Key, payload); err != nil {
				t.Fatal(err)
			}
			for _, replica := range replicas {
				f := NewFeed(10, 1, time.Second)
				if err = replica.Receive(ctx, f.Accept); err != nil {
					t.Fatal(err)
				}
				box := f.queues[Audience{Tenant: "east", User: "me", Channel: "jobs"}]
				if box == nil || len(box.updates) != 1 || box.updates[0].Reference != "job3" {
					t.Fatal("no update")
				}
			}
		})
	}
}
