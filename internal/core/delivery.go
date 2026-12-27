package core

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
)

func NewPublisher(endpoint string, config *tls.Config) (func(context.Context, application.Message) error, error) {
	return publisher(endpoint, config, func(m application.Message) string { return m.EventID })
}
func NewAccountPublisher(endpoint string, config *tls.Config) (func(context.Context, application.AccountNotice) error, error) {
	return publisher(endpoint, config, func(n application.AccountNotice) string { return n.EventID })
}
func publisher[T any](endpoint string, config *tls.Config, key func(T) string) (func(context.Context, T) error, error) {
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || config == nil || config.InsecureSkipVerify {
		return nil, errors.New("expected authenticated HTTPS endpoint")
	}
	client := http.Client{Transport: &http.Transport{TLSClientConfig: config.Clone()}, Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return func(ctx context.Context, m T) error {
		body, err := json.Marshal(m)
		if err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(ctx, "POST", endpoint, bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key(m))
		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode/100 != 2 {
			return errors.New("delivery was not acknowledged")
		}
		return nil
	}, nil
}

type pinger interface{ PingContext(context.Context) error }

func readiness(repo Repository) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		db, ok := repo.(pinger)
		if !ok || db.PingContext(ctx) != nil {
			send(w, 503, Record{"success": false})
			return
		}
		send(w, 200, Record{"success": true})
	}
}

// SecurityEvidence produces the same signed snapshot as audit-evidence.
// Delivery is explicit. A negative acknowledgement leaves the ledger intact.
type SecurityEvidence interface {
	ComplianceEvidence(context.Context, io.Writer, ed25519.PrivateKey) error
}

func ReportSecurity(ctx context.Context, source SecurityEvidence, endpoint string, tlsConfig *tls.Config, key ed25519.PrivateKey) error {
	if source == nil || tlsConfig == nil || len(tlsConfig.Certificates) == 0 || len(key) != ed25519.PrivateKeySize {
		return errors.New("missing security report configuration")
	}
	send, err := publisher(endpoint, tlsConfig, func(body json.RawMessage) string { sum := sha256.Sum256(body); return hex.EncodeToString(sum[:]) })
	if err != nil {
		return err
	}
	var packet bytes.Buffer
	if err = source.ComplianceEvidence(ctx, &packet, key); err != nil {
		return err
	}
	return send(ctx, bytes.TrimSpace(packet.Bytes()))
}
