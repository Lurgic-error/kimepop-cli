package integration

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	deliveryID  = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)
	bearerValue = regexp.MustCompile(`^[A-Za-z0-9._~+/-]{32,}={0,2}$`)
	traceHeader = regexp.MustCompile(`^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$`)
	errValue    = errors.New("invalid mapped integration fields")
	errDelivery = errors.New("integration delivery not confirmed")
)

func ValidDeliveryID(id string) bool { return deliveryID.MatchString(id) }
func RandomHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func TraceID(header string) string {
	id, _ := TraceContext(header)
	return id
}

// TraceContext discards invalid or absent parents. A shared trace ID alone
// cannot identify which of several delivery attempts the receiver committed.
func TraceContext(header string) (id, parent string) {
	if m := traceHeader.FindStringSubmatch(header); len(m) > 0 && strings.Trim(m[1], "0") != "" && strings.Trim(m[2], "0") != "" {
		return m[1], m[2]
	}
	return RandomHex(16), ""
}

// Map takes only values from an already authorized public record. No input
// payload, user object or unrestricted audit event is forwarded.
func (l Link) Map(row map[string]any) (map[string]any, error) {
	out := map[string]any{}
	for _, m := range l.Mappings {
		v := row[m.From]
		if v == nil && !m.Required {
			continue
		}
		if text, ok := v.(string); ok {
			switch m.Transform {
			case "trim":
				v = strings.TrimSpace(text)
			case "uppercase":
				v = strings.ToUpper(text)
			case "lowercase":
				v = strings.ToLower(text)
			}
		}
		out[m.To] = v
	}
	return out, l.CheckPayload(out)
}

func (l Link) CheckPayload(payload map[string]any) error {
	if payload == nil {
		return errValue
	}
	valid := 0
	for _, m := range l.Mappings {
		v, present := payload[m.To]
		if !present && !m.Required {
			continue
		}
		switch m.Kind() {
		case "boolean":
			if _, ok := v.(bool); !ok {
				return errValue
			}
		case "string":
			if _, ok := v.(string); !ok {
				return errValue
			}
		case "integer", "number":
			var number float64
			switch n := v.(type) {
			case float64:
				number = n
			case int:
				number = float64(n)
			case int64:
				number = float64(n)
			case json.Number:
				value, err := n.Float64()
				if err != nil {
					return errValue
				}
				number = value
			default:
				return errValue
			}
			if math.IsNaN(number) || math.IsInf(number, 0) || m.Kind() == "integer" && (math.Trunc(number) != number || math.Abs(number) > 9007199254740991) {
				return errValue
			}
		default:
			return errValue
		}
		valid++
	}
	if valid != len(payload) {
		return errValue
	}
	return nil
}

// DeliveryResult carries only operational metadata. A failed remote response
// can contain application secrets, so neither body nor URL is returned.
type DeliveryResult struct {
	ReceiptID            string
	Status               int
	TraceID, SpanID      string
	Retryable, Duplicate bool
}

func Invoke(ctx context.Context, l Link, id string, payload any) (DeliveryResult, error) {
	return DispatchLink(ctx, l, id, RandomHex(16), payload)
}

func trustedOrigin(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Path != "" || u.Opaque != "" || u.String() != raw {
		return false
	}
	local := u.Hostname() == "127.0.0.1" || u.Hostname() == "::1" || u.Hostname() == "localhost"
	mode := os.Getenv("APP_ENV")
	return u.Scheme == "https" || u.Scheme == "http" && local && (mode == "development" || mode == "test")
}

var linkHTTP = &http.Client{
	Transport:     &http.Transport{MaxConnsPerHost: 8, MaxIdleConns: 32, IdleConnTimeout: 30 * time.Second},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// DispatchLink makes exactly one attempt. Only a durable worker schedules
// retries. Redirects and environmental HTTP proxies cannot receive a bearer.
func DispatchLink(ctx context.Context, l Link, id, trace string, payload any) (DeliveryResult, error) {
	return DispatchSequence(ctx, l, id, trace, payload, "", 0)
}

// Fetch a scoped service credential for one attempt. A deployment owns
// its issuer and trust roots. No issuer setting is read from project files.
func clientToken(ctx context.Context, l Link) (string, error) {
	key := l.Env()
	raw := os.Getenv(key + "_TOKEN_URL")
	id, secret := os.Getenv(key+"_CLIENT_ID"), os.Getenv(key+"_CLIENT_SECRET")
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" || u.String() != raw || id == "" || secret == "" || len(id) > 1024 || len(secret) > 8192 {
		return "", ErrInvalidLink
	}
	client := *linkHTTP
	if path := os.Getenv(key + "_TOKEN_CA_FILE"); path != "" {
		data, err := os.ReadFile(path)
		roots := x509.NewCertPool()
		if err != nil || !roots.AppendCertsFromPEM(data) {
			return "", ErrInvalidLink
		}
		tr := linkHTTP.Transport.(*http.Transport).Clone()
		tr.TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
		client.Transport = tr
		defer tr.CloseIdleConnections()
	}
	form := url.Values{"grant_type": {"client_credentials"}, "scope": {l.Permission}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, raw, strings.NewReader(form.Encode()))
	if err != nil {
		return "", ErrInvalidLink
	}
	req.SetBasicAuth(url.QueryEscape(id), url.QueryEscape(secret))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return "", errDelivery
	}
	defer res.Body.Close()
	if res.StatusCode >= 500 || res.StatusCode == 429 || res.StatusCode == 408 {
		return "", errDelivery
	}
	if res.StatusCode != 200 {
		return "", ErrInvalidLink
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 32769))
	var response struct {
		Token string `json:"access_token"`
		Kind  string `json:"token_type"`
	}
	if err != nil || len(data) > 32768 || json.Unmarshal(data, &response) != nil || !strings.EqualFold(response.Kind, "Bearer") {
		return "", ErrInvalidLink
	}
	return response.Token, nil
}

func DispatchSequence(ctx context.Context, l Link, id, trace string, payload any, stream string, sequence int) (DeliveryResult, error) {
	result := DeliveryResult{TraceID: trace, SpanID: RandomHex(8)}
	if l.Ordered && (!ValidDeliveryID(stream) || sequence < 1 || sequence > 2147483647) || !l.Ordered && (stream != "" || sequence != 0) {
		return result, ErrInvalidLink
	}
	if !ValidDeliveryID(id) || checkLink(l) != nil || !l.Enabled || !traceHeader.MatchString("00-"+trace+"-"+result.SpanID+"-01") {
		return result, ErrInvalidLink
	}
	body, err := json.Marshal(payload)
	var shape map[string]any
	if err != nil || len(body) > 1<<20 || json.Unmarshal(body, &shape) != nil || l.CheckPayload(shape) != nil {
		return result, errValue
	}
	origin := strings.TrimSuffix(os.Getenv(l.Env()+"_ORIGIN"), "/")
	if !trustedOrigin(origin) {
		return result, ErrInvalidLink
	}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(l.TimeoutMS)*time.Millisecond)
	defer cancel()
	token := os.Getenv(l.Env() + "_TOKEN")
	if l.ClientCredentials {
		token, err = clientToken(ctx, l)
		if err != nil {
			result.Retryable = errors.Is(err, errDelivery)
			return result, err
		}
	}
	if len(token) > 16384 || !bearerValue.MatchString(token) {
		return result, ErrInvalidLink
	}
	req, err := http.NewRequestWithContext(ctx, l.Method, origin+l.Path, bytes.NewReader(body))
	if err != nil {
		return result, ErrInvalidLink
	}
	tenant := l.Tenant
	if tenant == "" {
		tenant = "default"
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", id)
	req.Header.Set("X-Kimepop-Integration", l.ID)
	req.Header.Set("X-Kimepop-Source", l.Source)
	req.Header.Set("X-Kimepop-Version", strconv.Itoa(l.Version))
	req.Header.Set("X-Kimepop-Tenant", tenant)
	if l.Organization != "" {
		req.Header.Set("X-Kimepop-Organization", l.Organization)
	}
	if l.Protocol == "event" {
		req.Header.Set("X-Kimepop-Topic", l.Topic)
		if l.Ordered {
			req.Header.Set("X-Kimepop-Stream", stream)
			req.Header.Set("X-Kimepop-Sequence", strconv.Itoa(sequence))
		}
	} else if l.Protocol == "queue" {
		req.Header.Set("X-Kimepop-Queue", l.Topic)
	}
	req.Header.Set("traceparent", "00-"+trace+"-"+result.SpanID+"-01")
	req.Header.Set("X-Correlation-ID", trace)
	res, err := linkHTTP.Do(req)
	if err != nil {
		result.Retryable = true
		return result, errDelivery
	}
	defer res.Body.Close()
	result.Status = res.StatusCode
	result.Retryable = result.Status == 408 || result.Status == 429 || result.Status >= 500
	if result.Status < 200 || result.Status >= 300 || res.Header.Get("X-Kimepop-Receipt") != id {
		return result, errDelivery
	}
	var ack struct{ Success, Duplicate bool }
	data, err := io.ReadAll(io.LimitReader(res.Body, (1<<20)+1))
	if err != nil || len(data) > 1<<20 || json.Unmarshal(data, &ack) != nil || !ack.Success {
		return result, errDelivery
	}
	result.ReceiptID = id
	result.Duplicate = ack.Duplicate
	return result, nil
}

// MandateView is the v1 public read projection from the access service.
type MandateView struct {
	Delegate, Resource, Operation, Purpose, Tenant, Status string
	Archived                                               *bool `json:"isArchived"`
	ValidFrom, ValidUntil                                  time.Time
}

func ReadMandate(ctx context.Context, provider, collection, idField, id string, timeoutMS int) (MandateView, error) {
	var empty MandateView
	prefix := "KIMEPOP_DELEGATION_" + strings.ToUpper(strings.ReplaceAll(provider, "-", "_"))
	origin, token := os.Getenv(prefix+"_ORIGIN"), os.Getenv(prefix+"_TOKEN")
	if !trustedOrigin(origin) || !serviceKey.MatchString(provider) || !serviceKey.MatchString(collection) || !serviceKey.MatchString(idField) || !ValidDeliveryID(id) || !bearerValue.MatchString(token) || timeoutMS < 100 || timeoutMS > 5000 {
		return empty, ErrInvalidLink
	}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(timeoutMS)*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", origin+"/api/v1/"+collection+"/"+id, nil)
	if err != nil {
		return empty, ErrInvalidLink
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Cache-Control", "no-store")
	res, err := linkHTTP.Do(req)
	if err != nil {
		return empty, ErrInvalidLink
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return empty, ErrInvalidLink
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, 65537))
	var result struct {
		Success bool
		Data    json.RawMessage
	}
	var metadata map[string]any
	var view MandateView
	if err != nil || len(raw) > 65536 || json.Unmarshal(raw, &result) != nil || !result.Success || json.Unmarshal(result.Data, &metadata) != nil || metadata[idField] != id || json.Unmarshal(result.Data, &view) != nil {
		return empty, ErrInvalidLink
	}
	return view, nil
}

// InvokeOrdered is the typed client's explicit path for a caller which owns
// a durable per-record sequence. Retries must retain all three identifiers.
func InvokeOrdered(ctx context.Context, raw []byte, name, id, stream string, sequence int, payload any) (DeliveryResult, error) {
	cfg, err := ParseContracts(raw)
	if err != nil {
		return DeliveryResult{}, err
	}
	for _, l := range cfg.Integrations {
		if l.ID == name && l.Source == cfg.Service && l.Enabled && l.Ordered {
			return DispatchSequence(ctx, l, id, RandomHex(16), payload, stream, sequence)
		}
	}
	return DeliveryResult{}, ErrInvalidLink
}
