package integration

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestAuthorizedFeed(t *testing.T) {
	subject := Audience{Tenant: "east", User: "member", Channel: "jobs"}
	feed := NewFeed(2, 1, 20*time.Millisecond)
	var allowed atomic.Bool
	var checks atomic.Int64
	allowed.Store(true)
	server := httptest.NewServer(feed.Handler(func(r *http.Request) (Audience, error) {
		checks.Add(1)
		if !allowed.Load() || r.Header.Get("Authorization") != "test" {
			return Audience{}, errState
		}
		return subject, nil
	}))
	defer server.Close()
	get := func(token, since string) *http.Response {
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		t.Cleanup(cancel)
		r, _ := http.NewRequestWithContext(ctx, "GET", server.URL+"/events/jobs", nil)
		r.Header.Set("Authorization", token)
		r.Header.Set("Last-Event-ID", since)
		resp, err := server.Client().Do(r)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { resp.Body.Close() })
		return resp
	}
	if get("", "").StatusCode != 403 {
		t.Fatal("anonymous")
	}
	if err := feed.Publish(subject, "a1", "record1"); err != nil {
		t.Fatal(err)
	}
	other := subject
	other.Tenant = "west"
	if err := feed.Publish(other, "z1", "private"); err != nil {
		t.Fatal(err)
	}
	if err := feed.Publish(subject, "a2", "record2"); err != nil {
		t.Fatal(err)
	}
	if get("test", "z1").StatusCode != 409 {
		t.Fatal("foreign cursor")
	}
	r := get("test", "a1")
	if r.StatusCode != 200 {
		t.Fatal(r.StatusCode)
	}
	if get("test", "").StatusCode != 429 {
		t.Fatal("quota")
	}
	scan := bufio.NewScanner(r.Body)
	var seen string
	for scan.Scan() {
		seen += scan.Text()
		if strings.HasPrefix(scan.Text(), ": ping") {
			break
		}
	}
	if !strings.Contains(seen, "record2") || strings.Contains(seen, "record1") || strings.Contains(seen, "private") || !strings.Contains(seen, "ping") {
		t.Fatal(seen)
	}
	allowed.Store(false)
	if err := feed.Publish(subject, "a3", "revoked"); err != nil {
		t.Fatal(err)
	}
	rest, err := io.ReadAll(r.Body)
	if err != nil || strings.Contains(string(rest), "revoked") || checks.Load() < 5 {
		t.Fatal("revocation", err)
	}
}
func TestWebSocketFeed(t *testing.T) {
	f := NewFeed(10, 2, time.Second)
	for _, channel := range []string{"records", "jobs", "workflows", "dashboard", "notifications"} {
		a := Audience{Tenant: "east", User: "member", Channel: channel}
		server := httptest.NewServer(f.Handler(func(*http.Request) (Audience, error) { return a, nil }))
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		if err := f.Publish(a, "abc", "id1"); err != nil {
			t.Fatal(err)
		}
		socket, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"/events/"+channel, nil)
		if err != nil {
			t.Fatal(err)
		}
		_, msg, err := socket.Read(ctx)
		if err != nil || !strings.Contains(string(msg), "id1") {
			t.Fatal(err)
		}
		socket.CloseNow()
		cancel()
		server.Close()
	}
}
