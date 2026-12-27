package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

var (
	ErrBusy        = errors.New("dependency concurrency limit")
	ErrOpen        = errors.New("dependency circuit open")
	errUnavailable = errors.New("dependency unavailable")
	errResponse    = errors.New("dependency rejected request or invalid response")
)

type Policy struct {
	Timeout, BaseDelay, Cooldown time.Duration
	Parallel, Retries, Trip      int
}
type Health struct {
	Open        bool
	Failures    int
	LastSuccess time.Time
}
type Discovery func(context.Context) (string, error)
type Dependency struct {
	client  http.Client
	resolve Discovery
	policy  Policy
	slots   chan struct{}
	mu      sync.Mutex
	health  Health
	until   time.Time
}

func NewDependency(client *http.Client, p Policy, resolve Discovery) (*Dependency, error) {
	if client == nil || resolve == nil || p.Parallel < 1 || p.Parallel > 1024 || p.Retries < 0 || p.Retries > 5 || p.Retries > 0 && (p.BaseDelay <= 0 || p.BaseDelay > time.Second) || p.Timeout <= 0 || p.Timeout > time.Minute || p.Trip < 1 || p.Cooldown <= 0 {
		return nil, errState
	}
	c := *client
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	if tr, ok := c.Transport.(*http.Transport); ok {
		if tr.TLSClientConfig != nil && tr.TLSClientConfig.InsecureSkipVerify {
			return nil, errState
		}
	}
	return &Dependency{client: c, resolve: resolve, policy: p, slots: make(chan struct{}, p.Parallel)}, nil
}
func (d *Dependency) Health() Health { d.mu.Lock(); defer d.mu.Unlock(); return d.health }
func (d *Dependency) permit() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.health.Open {
		return true
	}
	if time.Now().Before(d.until) {
		return false
	}
	d.until = time.Now().Add(d.policy.Cooldown)
	return true
}
func (d *Dependency) record(err error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if err == nil {
		d.health = Health{LastSuccess: time.Now().UTC()}
		return
	}
	if !errors.Is(err, errUnavailable) {
		return
	}
	d.health.Failures++
	if d.health.Failures >= d.policy.Trip {
		d.health.Open = true
		d.until = time.Now().Add(d.policy.Cooldown)
	}
}

// Request sends one JSON operation to a trusted resolver's HTTPS origin.
// Fallback is for independent safe reads and must enforce the same policy.
func Request[T any](ctx context.Context, d *Dependency, method, path string, input any, fallback func(context.Context) (T, error)) (T, error) {
	var zero T
	if d == nil || method != "GET" && method != "POST" && method != "PUT" && method != "PATCH" && method != "DELETE" || !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") || strings.ContainsAny(path, "#\\") {
		return zero, errState
	}
	u, err := url.ParseRequestURI(path)
	if err != nil || u.IsAbs() || strings.Contains(u.Path, "..") || strings.HasPrefix(u.Path, "//") {
		return zero, errState
	}
	if err = ctx.Err(); err != nil {
		return zero, err
	}
	select {
	case d.slots <- struct{}{}:
		defer func() { <-d.slots }()
	default:
		return zero, ErrBusy
	}
	op, cancel := context.WithTimeout(ctx, d.policy.Timeout)
	defer cancel()
	recoverRead := func(cause error) (T, error) {
		if method == "GET" && fallback != nil && op.Err() == nil {
			return fallback(op)
		}
		return zero, cause
	}
	if !d.permit() {
		return recoverRead(ErrOpen)
	}
	var data []byte
	if input != nil {
		data, err = json.Marshal(input)
		if err != nil || len(data) > 1<<20 {
			return zero, errState
		}
	}
	for attempt := 0; ; attempt++ {
		if attempt > 0 {
			delay := d.policy.BaseDelay << (attempt - 1)
			select {
			case <-op.Done():
				return zero, op.Err()
			case <-time.After(delay/2 + rand.N(delay/2+1)):
			}
		}
		var result T
		err = d.send(op, method, path, data, &result)
		if op.Err() != nil {
			return zero, op.Err()
		}
		if err == nil {
			d.record(nil)
			return result, nil
		}
		if !errors.Is(err, errUnavailable) {
			return zero, err
		}
		if method != "GET" || attempt >= d.policy.Retries {
			d.record(err)
			return recoverRead(err)
		}
	}
}
func (d *Dependency) send(ctx context.Context, method, path string, body []byte, out any) error {
	base, err := d.resolve(ctx)
	if err != nil {
		return errUnavailable
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return errState
	}
	req, err := http.NewRequestWithContext(ctx, method, base+path, bytes.NewReader(body))
	if err != nil {
		return errState
	}
	req.Header.Set("Accept", "application/json")
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	response, err := d.client.Do(req)
	if err != nil {
		return errUnavailable
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case 502, 503, 504:
		return errUnavailable
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return errResponse
	}
	b, err := io.ReadAll(io.LimitReader(response.Body, (1<<20)+1))
	if err != nil || len(b) > 1<<20 || json.Unmarshal(b, out) != nil {
		return errResponse
	}
	return nil
}
