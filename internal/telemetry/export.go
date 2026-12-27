// Package telemetry emits low-cardinality operational events separately
// from the service audit log. Names must be static service definitions.
package telemetry

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type Config struct {
	Service, Level, Origin string
	SamplePercent          int
	Log                    io.Writer
	Client                 *http.Client
}
type Monitor struct {
	config      Config
	traceOrigin string
	logger      *slog.Logger
	mu, send    sync.Mutex
	pending     []item
	dropped     atomic.Uint64
}

var label = regexp.MustCompile(`^[A-Za-z0-9][a-zA-Z0-9._-]{0,79}$`)
var parent = regexp.MustCompile(`^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$`)
var errConfig = errors.New("invalid telemetry configuration")
var errDelivery = errors.New("telemetry export unavailable")

type fields = map[string]any
type item struct{ span, log fields }
type traceKey struct{}
type trace struct {
	id, span, correlation string
	sampled               bool
}

// NewTraceTarget sends only spans to a dedicated OTLP/HTTP receiver.
// A common collector may still receive operational logs.
func NewTraceTarget(cfg Config, backend, origin string) (*Monitor, error) {
	if backend == "" && origin == "" {
		return New(cfg)
	}
	if origin == "" || (backend != "jaeger" && backend != "tempo") {
		return nil, errConfig
	}
	dest := cfg
	dest.Origin = origin
	m, err := New(dest)
	if err != nil {
		return nil, err
	}
	if _, err = New(cfg); err != nil {
		return nil, err
	}
	m.traceOrigin = origin
	m.config.Origin = cfg.Origin
	return m, nil
}

// CollectorClient limits private trust roots to the configured collector.
func CollectorClient(certificate string) (*http.Client, error) {
	if certificate == "" {
		return http.DefaultClient, nil
	}
	pem, err := os.ReadFile(certificate)
	roots := x509.NewCertPool()
	if err != nil || !roots.AppendCertsFromPEM(pem) {
		return nil, errConfig
	}
	return &http.Client{Transport: &http.Transport{
		TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots},
	}}, nil
}

// TraceID returns the request trace, independent of any local audit ID.
func TraceID(ctx context.Context) string {
	t, _ := ctx.Value(traceKey{}).(trace)
	return t.id
}

func New(cfg Config) (*Monitor, error) {
	var level slog.Level
	if !label.MatchString(cfg.Service) || cfg.SamplePercent < 0 || cfg.SamplePercent > 100 || level.UnmarshalText([]byte(cfg.Level)) != nil {
		return nil, errConfig
	}
	if cfg.Log == nil {
		cfg.Log = io.Discard
	}
	if cfg.Origin != "" {
		u, err := url.Parse(cfg.Origin)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || cfg.Client == nil {
			return nil, errConfig
		}
		c := *cfg.Client
		if tr, ok := c.Transport.(*http.Transport); ok && tr.TLSClientConfig != nil && tr.TLSClientConfig.InsecureSkipVerify {
			return nil, errConfig
		}
		c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		cfg.Client = &c
	}
	return &Monitor{config: cfg, logger: slog.New(slog.NewJSONHandler(cfg.Log, &slog.HandlerOptions{Level: level}))}, nil
}
func random(n int) string { b := make([]byte, n); rand.Read(b); return hex.EncodeToString(b) }
func Extract(ctx context.Context, h http.Header) context.Context {
	match := parent.FindStringSubmatch(h.Get("Traceparent"))
	if match == nil || strings.Trim(match[1], "0") == "" || strings.Trim(match[2], "0") == "" {
		return ctx
	}
	return context.WithValue(ctx, traceKey{}, trace{id: match[1], span: match[2], sampled: strings.Contains("13579bdf", match[3][1:])})
}
func Inject(ctx context.Context, h http.Header) {
	t, ok := ctx.Value(traceKey{}).(trace)
	if !ok {
		return
	}
	flags := "00"
	if t.sampled {
		flags = "01"
	}
	h.Set("Traceparent", "00-"+t.id+"-"+t.span+"-"+flags)
}
func attr(key, value string) fields { return fields{"key": key, "value": fields{"stringValue": value}} }
func (m *Monitor) Start(ctx context.Context, kind, operation string, attributes map[string]string) (context.Context, func(error)) {
	t, _ := ctx.Value(traceKey{}).(trace)
	if t.id == "" {
		t.id = random(16)
		var b [1]byte
		rand.Read(b[:])
		t.sampled = int(b[0])*100 < 256*m.config.SamplePercent
	} else if m.config.SamplePercent == 0 {
		t.sampled = false
	}
	prior := t.span
	t.span = random(8)
	ctx = context.WithValue(ctx, traceKey{}, t)
	if !t.sampled || !label.MatchString(operation) {
		return ctx, func(error) {}
	}
	classes := map[string]int{"http": 2, "database": 3, "usecase": 1, "client": 3, "event": 4, "worker": 5, "custom": 1}
	code := classes[kind]
	if code == 0 {
		return ctx, func(error) {}
	}
	tags := []fields{attr("operation.kind", kind)}
	if t.correlation != "" {
		tags = append(tags, attr("correlation.id", t.correlation))
	}
	switch s := attributes["status"]; s {
	case "ok", "failed", "retry":
		tags = append(tags, attr("status", s))
	}
	start := time.Now()
	var once sync.Once
	return ctx, func(cause error) {
		once.Do(func() {
			end := time.Now()
			level, severity, state := slog.LevelInfo, 9, 1
			if cause != nil {
				level, severity, state = slog.LevelError, 17, 2
			}
			entry := item{span: fields{"traceId": t.id, "spanId": t.span, "name": operation, "kind": code, "startTimeUnixNano": fmt.Sprint(start.UnixNano()), "endTimeUnixNano": fmt.Sprint(end.UnixNano()), "attributes": tags, "status": fields{"code": state}}}
			if prior != "" {
				entry.span["parentSpanId"] = prior
			}
			if m.logger.Enabled(ctx, level) {
				m.logger.Log(ctx, level, "operation", "service", m.config.Service, "operation", operation, "kind", kind, "traceId", t.id, "spanId", t.span, "correlationId", t.correlation, "error", cause != nil, "elapsedMs", end.Sub(start).Milliseconds())
				entry.log = fields{"traceId": t.id, "spanId": t.span, "timeUnixNano": fmt.Sprint(end.UnixNano()), "severityNumber": severity, "severityText": level.String(), "attributes": tags, "body": fields{"stringValue": operation}}
			}
			if m.config.Origin == "" && m.traceOrigin == "" {
				return
			}
			m.mu.Lock()
			defer m.mu.Unlock()
			if len(m.pending) >= 1024 {
				m.dropped.Add(1)
				return
			}
			m.pending = append(m.pending, entry)
		})
	}
}
func (m *Monitor) Dropped() uint64 { return m.dropped.Load() }
func (m *Monitor) Flush(ctx context.Context) error {
	m.send.Lock()
	defer m.send.Unlock()
	m.mu.Lock()
	batch := m.pending
	m.pending = nil
	m.mu.Unlock()
	var logs, spans []fields
	for _, v := range batch {
		spans = append(spans, v.span)
		if v.log != nil {
			logs = append(logs, v.log)
		}
	}
	send := func(path, resource, scope, key string, items []fields) error {
		origin := m.config.Origin
		if path == "/v1/traces" && m.traceOrigin != "" {
			origin = m.traceOrigin
		}
		if len(items) == 0 || origin == "" {
			return nil
		}
		inner := fields{"scope": fields{"name": "kimepop"}, key: items}
		outer := fields{"resource": fields{"attributes": []fields{attr("service.name", m.config.Service)}}, scope: []fields{inner}}
		data, err := json.Marshal(fields{resource: []fields{outer}})
		if err != nil {
			return err
		}
		op, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		r, err := http.NewRequestWithContext(op, "POST", origin+path, bytes.NewReader(data))
		if err != nil {
			return errConfig
		}
		r.Header.Set("Content-Type", "application/json")
		response, err := m.config.Client.Do(r)
		if err != nil {
			return errDelivery
		}
		defer response.Body.Close()
		if response.StatusCode != 200 {
			return errDelivery
		}
		var ack struct {
			PartialSuccess *struct{ RejectedSpans, RejectedLogRecords json.Number }
		}
		if json.NewDecoder(io.LimitReader(response.Body, 8192)).Decode(&ack) != nil {
			return errDelivery
		}
		if p := ack.PartialSuccess; p != nil && (p.RejectedSpans != "" && p.RejectedSpans != "0" || p.RejectedLogRecords != "" && p.RejectedLogRecords != "0") {
			return errDelivery
		}
		return nil
	}
	err := errors.Join(send("/v1/traces", "resourceSpans", "scopeSpans", "spans", spans), send("/v1/logs", "resourceLogs", "scopeLogs", "logRecords", logs))
	if err != nil {
		m.dropped.Add(uint64(len(batch)))
	}
	return err
}

type recorder struct {
	http.ResponseWriter
	code int
}

func (w *recorder) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *recorder) WriteHeader(n int) {
	if w.code == 0 && n >= 200 {
		w.code = n
	}
	w.ResponseWriter.WriteHeader(n)
}
func (w *recorder) Write(b []byte) (int, error) {
	if w.code == 0 {
		w.code = 200
	}
	return w.ResponseWriter.Write(b)
}
func (m *Monitor) HTTP(operation string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := Extract(r.Context(), r.Header)
		t, _ := ctx.Value(traceKey{}).(trace)
		t.correlation = r.Header.Get("X-Correlation-ID")
		if !label.MatchString(t.correlation) {
			t.correlation = random(16)
		}
		ctx, done := m.Start(context.WithValue(ctx, traceKey{}, t), "http", operation, nil)
		rw := &recorder{ResponseWriter: w}
		next.ServeHTTP(rw, r.WithContext(m.Attach(ctx)))
		if rw.code >= 500 {
			done(errDelivery)
		} else {
			done(nil)
		}
	})
}

type monitorKey struct{}

func (m *Monitor) Attach(ctx context.Context) context.Context {
	return context.WithValue(ctx, monitorKey{}, m)
}
func Begin(ctx context.Context, kind, operation string) (context.Context, func(error)) {
	m, _ := ctx.Value(monitorKey{}).(*Monitor)
	if m == nil {
		return ctx, func(error) {}
	}
	return m.Start(ctx, kind, operation, nil)
}

// Run drains bounded, best-effort telemetry batches. Business audit delivery
// must remain on its own durable path.
func (m *Monitor) Run(ctx context.Context) {
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			_ = m.Flush(ctx)
		case <-ctx.Done():
			return
		}
	}
}
