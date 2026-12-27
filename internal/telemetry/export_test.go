package telemetry

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestTelemetryExport(t *testing.T) {
	var mu sync.Mutex
	emitted := map[string][]string{}
	sink := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, err := io.ReadAll(r.Body)
		if err != nil || r.Method != "POST" || !json.Valid(b) || strings.Contains(string(b), "sensitive") || !strings.Contains(string(b), "orders") {
			t.Error("invalid payload")
		}
		mu.Lock()
		emitted[r.URL.Path] = append(emitted[r.URL.Path], string(b))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, "{}")
	}))
	defer sink.Close()
	var log bytes.Buffer
	cfg := Config{Service: "orders", Level: "info", SamplePercent: 100, Log: &log, Origin: sink.URL, Client: sink.Client()}
	m, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	root := "0af7651916cd43dd8448eb211c80319c"
	request := httptest.NewRequest("GET", "/private?token=sensitive", nil)
	request.Header.Set("Traceparent", "00-"+root+"-b7ad6b7169203331-01")
	request.Header.Set("X-Correlation-ID", "corr1")
	request.Header.Set("Authorization", "Bearer sensitive")
	target := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		for _, kind := range []string{"database", "usecase", "worker", "event", "client", "custom"} {
			child, finish := m.Start(ctx, kind, "Reserve", map[string]string{"password": "sensitive", "status": "ok", "sql": "sensitive"})
			carrier := http.Header{}
			Inject(child, carrier)
			if !strings.Contains(carrier.Get("Traceparent"), root) || carrier.Get("Traceparent") == r.Header.Get("Traceparent") {
				t.Error("context")
			}
			finish(errors.New("sensitive"))
		}
		w.WriteHeader(502)
	})
	m.HTTP("Read", target).ServeHTTP(httptest.NewRecorder(), request)
	if err = m.Flush(t.Context()); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(log.String(), "sensitive") || !strings.Contains(log.String(), root) || !strings.Contains(log.String(), "corr1") || !strings.Contains(log.String(), "Reserve") || !strings.Contains(log.String(), "error") {
		t.Fatal("unsafe or incomplete logs")
	}
	mu.Lock()
	defer mu.Unlock()
	for _, path := range []string{"/v1/logs", "/v1/traces"} {
		payload := strings.Join(emitted[path], "")
		if !strings.Contains(payload, root) || !strings.Contains(payload, "Reserve") || !strings.Contains(payload, "Read") {
			t.Error(path)
		}
	}
}
func TestSamplingPolicy(t *testing.T) {
	var b bytes.Buffer
	if _, err := New(Config{Log: &b, Service: "test", Level: "info", Origin: "http://example.org"}); err == nil {
		t.Fatal("plain export")
	}
	for _, cfg := range []Config{{Log: &b, Service: "test", Level: "info", SamplePercent: 0}, {Log: &b, Service: "test", Level: "error", SamplePercent: 100}} {
		m, err := New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		ctx, done := m.Start(context.Background(), "worker", "Process", nil)
		done(nil)
		h := http.Header{}
		Inject(ctx, h)
		if len(h.Get("Traceparent")) != 55 || b.Len() != 0 {
			t.Fatal("sampling", b.String())
		}
	}
}

func TestTraceDestinations(t *testing.T) {
	for _, name := range []string{"jaeger", "tempo"} {
		t.Run(name, func(t *testing.T) {
			var log bytes.Buffer
			var paths []string
			sink := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				b, _ := io.ReadAll(r.Body)
				if !bytes.Contains(b, []byte("resourceSpans")) || bytes.Contains(b, []byte("private")) {
					t.Error("unexpected payload")
				}
				paths = append(paths, r.URL.Path)
				io.WriteString(w, "{}")
			}))
			defer sink.Close()
			cfg := Config{Service: "inventory", Client: sink.Client(), Log: &log, SamplePercent: 100, Level: "info"}
			m, err := NewTraceTarget(cfg, name, sink.URL)
			if err != nil {
				t.Fatal(err)
			}
			_, done := m.Start(t.Context(), "usecase", "update", map[string]string{"audit": "private"})
			done(errors.New("private"))
			if err = m.Flush(t.Context()); err != nil || strings.Join(paths, ",") != "/v1/traces" || log.Len() == 0 || strings.Contains(log.String(), "private") {
				t.Fatal(err, paths)
			}
			for _, url := range []string{"", "http://localhost", sink.URL + "/logs"} {
				if _, err = NewTraceTarget(cfg, name, url); err == nil {
					t.Error("accepted invalid target")
				}
			}
		})
	}
}
