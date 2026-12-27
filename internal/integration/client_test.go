package integration

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type reply struct{ Status string }

func TestDependencyPolicy(t *testing.T) {
	var count atomic.Int32
	var unavailable atomic.Bool
	ts := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer r.Body.Close()
		if r.Method != "GET" || r.URL.Path != "/status" {
			t.Error(r.URL.Path)
		}
		if count.Add(1) <= 2 || unavailable.Load() {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"Status":"ready"}`)
	}))
	defer ts.Close()
	settings := Policy{Timeout: 3 * time.Second, Parallel: 1, Retries: 2, BaseDelay: time.Millisecond, Trip: 1, Cooldown: time.Minute}
	d, err := NewDependency(ts.Client(), settings, func(ctx context.Context) (string, error) { return ts.URL, nil })
	if err != nil {
		t.Fatal(err)
	}
	get := func(method string) (reply, error) { return Request[reply](t.Context(), d, method, "/status", nil, nil) }
	if result, err := get("GET"); err != nil || result.Status != "ready" || count.Load() != 3 {
		t.Fatal(result, err, count.Load())
	}
	if _, err := Request[reply](t.Context(), d, "GET", "//other.example/path", nil, nil); err == nil {
		t.Fatal("external authority")
	}
	unavailable.Store(true)
	if _, err := get("GET"); err == nil || count.Load() != 6 || d.Health().Failures != 1 {
		t.Fatal(count.Load(), err)
	}
	result, err := Request[reply](t.Context(), d, "GET", "/status", nil, func(ctx context.Context) (reply, error) { return reply{"offline"}, nil })
	if err != nil || result.Status != "offline" || count.Load() != 6 || !d.Health().Open {
		t.Fatal("circuit", err)
	}
	if _, err := get("GET"); !errors.Is(err, ErrOpen) {
		t.Fatal("open", err)
	}
}
func TestDependencyCancellation(t *testing.T) {
	arrived := make(chan struct{})
	ts := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(arrived)
		<-r.Context().Done()
	}))
	defer ts.Close()
	d, err := NewDependency(ts.Client(), Policy{Timeout: 3 * time.Second, Parallel: 1, Trip: 2, Cooldown: time.Minute}, func(context.Context) (string, error) { return ts.URL, nil })
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	stop := make(chan error, 1)
	go func() { _, err := Request[reply](ctx, d, "GET", "/slow", nil, nil); stop <- err }()
	select {
	case <-arrived:
	case <-time.After(time.Second * 5):
		t.Fatal("not started")
	}
	if _, err := Request[reply](ctx, d, "GET", "/slow", nil, nil); !errors.Is(err, ErrBusy) {
		t.Fatal(err)
	}
	cancel()
	if err = <-stop; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}
func TestDependencyFailClosed(t *testing.T) {
	var n atomic.Int32
	ts := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n.Add(1)
		if strings.HasPrefix(r.URL.Path, "/restricted") {
			w.WriteHeader(403)
			return
		}
		w.WriteHeader(503)
	}))
	defer ts.Close()
	d, err := NewDependency(ts.Client(), Policy{Timeout: 3 * time.Second, Parallel: 2, Trip: 3, Cooldown: time.Minute, Retries: 2, BaseDelay: time.Millisecond}, func(context.Context) (string, error) { return ts.URL, nil })
	if err != nil {
		t.Fatal(err)
	}
	fallback := func(context.Context) (reply, error) { t.Error("fallback"); return reply{}, nil }
	if _, err := Request[reply](t.Context(), d, "GET", "/restricted", nil, fallback); err == nil {
		t.Fatal("access")
	}
	if _, err := Request[reply](t.Context(), d, "POST", "/write", reply{"request"}, fallback); err == nil || n.Load() != 2 {
		t.Fatal("retried unsafe write")
	}
}
