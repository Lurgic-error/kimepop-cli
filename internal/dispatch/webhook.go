package dispatch

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"time"
)

type Publisher struct {
	Endpoints []string
	KeyID     string
	Key       []byte
	Timeout   time.Duration
	Transport http.RoundTripper
}
type Envelope struct {
	Version   int    `json:"version"`
	Tenant    string `json:"tenant"`
	ID        string `json:"id"`
	Name      string `json:"event"`
	Reference string `json:"reference"`
}

var safeID = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,199}$`)

func signature(key []byte, id, stamp string, data []byte) []byte {
	h := hmac.New(sha256.New, key)
	h.Write([]byte("kimepop-webhook-v1\n" + id + "\n" + stamp + "\n"))
	h.Write(data)
	return h.Sum(nil)
}

// Verify checks authenticity and clock skew. Persist the envelope ID
// alongside the subscriber's business change to reject duplicate delivery.
func Verify(headers http.Header, body []byte, at time.Time, keys map[string][]byte) bool {
	for _, h := range []string{"X-Kimepop-Key", "X-Kimepop-Time", "X-Kimepop-Signature"} {
		if len(headers.Values(h)) != 1 {
			return false
		}
	}
	id, stamp := headers.Get("X-Kimepop-Key"), headers.Get("X-Kimepop-Time")
	seconds, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil || seconds < at.Unix()-300 || seconds > at.Unix()+300 || !safeID.MatchString(id) || len(keys[id]) < 32 || len(body) > 128<<10 {
		return false
	}
	got, err := hex.DecodeString(headers.Get("X-Kimepop-Signature"))
	return err == nil && hmac.Equal(got, signature(keys[id], id, stamp, body))
}

func (p Publisher) post(ctx context.Context, endpoint, id string, now time.Time, value any) (http.Header, error) {
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.RawQuery != "" || u.ForceQuery || u.Path == "" || !slices.Contains(p.Endpoints, endpoint) || !safeID.MatchString(id) || len(p.Key) < 32 || !safeID.MatchString(p.KeyID) || p.Timeout <= 0 || p.Timeout > 30*time.Second {
		return nil, errDelivery
	}
	data, err := json.Marshal(value)
	if err != nil || len(data) > 128<<10 {
		return nil, errDelivery
	}
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, bytes.NewReader(data))
	if err != nil {
		return nil, errDelivery
	}
	stamp := strconv.FormatInt(now.Unix(), 10)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", id)
	req.Header.Set("X-Kimepop-Key", p.KeyID)
	req.Header.Set("X-Kimepop-Time", stamp)
	req.Header.Set("X-Kimepop-Signature", hex.EncodeToString(signature(p.Key, p.KeyID, stamp, data)))
	transport := p.Transport
	if transport == nil {
		transport = &http.Transport{DisableKeepAlives: true, MaxResponseHeaderBytes: 16 << 10, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS13}}
	}
	client := http.Client{Timeout: p.Timeout, Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return nil, errDelivery
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, errDelivery
	}
	return res.Header, nil
}

func (p Publisher) Gateway(endpoint, tenant, channel string) Sender {
	return func(ctx context.Context, n Notice) (string, error) {
		if !safeID.MatchString(tenant) || n.Tenant != tenant || channel != n.Channel || !slices.Contains([]string{"email", "sms", "push", "webhook", "whatsapp"}, channel) || n.Recipient == "" || n.Body == "" {
			return "", errDelivery
		}
		headers, err := p.post(ctx, endpoint, n.ID, time.Now(), map[string]any{"version": 1, "tenant": tenant, "channel": channel, "recipient": n.Recipient, "id": n.ID, "text": n.Body})
		if err != nil || !safeID.MatchString(headers.Get("X-Receipt")) {
			return "", errDelivery
		}
		return headers.Get("X-Receipt"), nil
	}
}

type Admin struct {
	Tenant, ID string
	Manage     bool
}
type Subscriber struct {
	Endpoint  string
	Events    []string
	Suspended bool
	History   []Step
}
type Delivery struct {
	Subscriber, Receipt, KeyID, Status string
	Event                              Envelope
	Due                                time.Time
	Attempts                           int
	History                            []Step
}
type Subscriptions struct {
	Tenant      string
	Subscribers map[string]Subscriber
	Deliveries  map[string]Delivery
	Attempts    int
	Delay       time.Duration
}

func (s Subscriptions) allows(p Admin) bool {
	return s.Tenant != "" && p.Tenant == s.Tenant && p.Manage && safeID.MatchString(p.ID)
}
func (s *Subscriptions) Add(ctx context.Context, p Admin, id, target string, events []string, client Publisher, at time.Time) error {
	if !s.allows(p) || !safeID.MatchString(id) || s.Subscribers[id].Endpoint != "" || len(events) == 0 || len(events) > 128 || s.Attempts <= 0 || s.Attempts > 12 || s.Delay <= 0 || s.Delay > time.Hour {
		return errDelivery
	}
	for _, name := range events {
		if !safeID.MatchString(name) || name == "challenge" {
			return errDelivery
		}
	}
	challenge := rand.Text()
	headers, err := client.post(ctx, target, challenge, at, Envelope{Version: 1, Name: "challenge", Tenant: s.Tenant, ID: challenge})
	if err != nil || headers.Get("X-Kimepop-Challenge") != challenge {
		return errDelivery
	}
	if s.Subscribers == nil {
		s.Subscribers = map[string]Subscriber{}
	}
	s.Subscribers[id] = Subscriber{Endpoint: target, Events: slices.Clone(events), History: []Step{{at, "verified by " + p.ID}}}
	return nil
}
func (s *Subscriptions) Suspend(p Admin, id string, suspended bool, at time.Time) error {
	sub, ok := s.Subscribers[id]
	if !ok || !s.allows(p) || sub.Suspended == suspended {
		return errDelivery
	}
	sub.Suspended = suspended
	sub.History = append(sub.History, Step{at, "suspended=" + strconv.FormatBool(suspended) + " by " + p.ID})
	s.Subscribers[id] = sub
	return nil
}
func (s *Subscriptions) Enqueue(e Envelope, at time.Time) int {
	if e.Version != 1 || e.Tenant == "" || e.Tenant != s.Tenant || !safeID.MatchString(e.ID) || !safeID.MatchString(e.Reference) {
		return 0
	}
	if s.Deliveries == nil {
		s.Deliveries = map[string]Delivery{}
	}
	n := 0
	for id, sub := range s.Subscribers {
		if sub.Suspended || !slices.Contains(sub.Events, e.Name) {
			continue
		}
		key := fingerprint(e.Tenant, e.ID, id)
		if _, ok := s.Deliveries[key]; ok {
			continue
		}
		s.Deliveries[key] = Delivery{Subscriber: id, Event: e, Status: "queued", Due: at, History: []Step{{at, "queued"}}}
		n++
	}
	return n
}
func (s Subscriptions) Pending(at time.Time) []string {
	var ids []string
	for id, d := range s.Deliveries {
		if d.Event.Tenant == s.Tenant && d.Status == "queued" && !at.Before(d.Due) && !s.Subscribers[d.Subscriber].Suspended {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}
func (s *Subscriptions) Send(ctx context.Context, id string, client Publisher, at time.Time) error {
	d := s.Deliveries[id]
	sub, ok := s.Subscribers[d.Subscriber]
	if !ok || d.Status != "queued" || sub.Suspended || d.Event.Tenant != s.Tenant || at.Before(d.Due) || ctx.Err() != nil {
		return errDelivery
	}
	headers, err := client.post(ctx, sub.Endpoint, id, at, d.Event)
	d.Attempts++
	d.KeyID = client.KeyID
	if err == nil && safeID.MatchString(headers.Get("X-Receipt")) {
		d.Receipt = headers.Get("X-Receipt")
		d.Status = "delivered"
	} else if d.Attempts >= s.Attempts {
		d.Status = "failed"
	} else {
		d.Due = at.Add(s.Delay << (d.Attempts - 1))
	}
	d.History = append(d.History, Step{at, d.Status})
	s.Deliveries[id] = d
	if d.Status != "delivered" {
		return errDelivery
	}
	return nil
}
func (s Subscriptions) Failures(p Admin) []string {
	if !s.allows(p) {
		return nil
	}
	var ids []string
	for _, id := range slices.Sorted(maps.Keys(s.Deliveries)) {
		d := s.Deliveries[id]
		if d.Status == "failed" && d.Event.Tenant == p.Tenant {
			ids = append(ids, id)
		}
	}
	return ids
}
func (s *Subscriptions) Replay(p Admin, id string, at time.Time) error {
	d := s.Deliveries[id]
	if !s.allows(p) || d.Event.Tenant != p.Tenant || d.Status != "failed" || s.Subscribers[d.Subscriber].Suspended {
		return errDelivery
	}
	d.Status, d.Due, d.Attempts = "queued", at, 0
	d.History = append(d.History, Step{at, "replay by " + p.ID})
	s.Deliveries[id] = d
	return nil
}
