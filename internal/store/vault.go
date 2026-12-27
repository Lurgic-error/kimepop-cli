package store

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// VaultFieldKeys unwraps the service's keyring once at startup. Vault Transit
// must use a derived key with a context bound to this tenant and service.
// Never pass server errors through to callers or log response bodies.
func VaultFieldKeys(endpoint, name, token, ciphertext, tenant, service string, config *tls.Config) FieldKeySource {
	return func(ctx context.Context) (FieldKeys, error) {
		var empty FieldKeys
		u, err := url.Parse(endpoint)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || !keyID.MatchString(name) || token == "" || len(token) > 4096 || !strings.HasPrefix(ciphertext, "vault:v") || len(ciphertext) > 65536 || tenant == "" || service == "" || config == nil || config.InsecureSkipVerify {
			return empty, errKeys
		}
		scope, _ := json.Marshal([]string{"kp-field-keys-v1", tenant, service})
		payload, _ := json.Marshal(map[string]any{"ciphertext": ciphertext, "context": scope})
		u.Path = "/v1/transit/decrypt/" + name
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(payload))
		if err != nil {
			return empty, errKeys
		}
		req.Header.Set("X-Vault-Token", token)
		req.Header.Set("Content-Type", "application/json")
		transport := &http.Transport{TLSClientConfig: config.Clone(), DisableKeepAlives: true}
		client := http.Client{Transport: transport, Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		response, err := client.Do(req)
		if err != nil {
			return empty, errKeys
		}
		defer response.Body.Close()
		if response.StatusCode != http.StatusOK {
			return empty, errKeys
		}
		raw, err := io.ReadAll(io.LimitReader(response.Body, 65537))
		defer clear(raw)
		var envelope struct{ Data struct{ Plaintext []byte } }
		if err != nil || len(raw) > 65536 || schema.CheckJSON(raw) != nil || json.Unmarshal(raw, &envelope) != nil {
			return empty, errKeys
		}
		plain := envelope.Data.Plaintext
		defer clear(plain)
		var keys FieldKeys
		decoder := json.NewDecoder(bytes.NewReader(plain))
		decoder.DisallowUnknownFields()
		if schema.CheckJSON(plain) != nil || decoder.Decode(&keys) != nil {
			return empty, errKeys
		}
		return keys, nil
	}
}
