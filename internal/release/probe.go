package release

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func (m Manifest) Probe(ctx context.Context, origin string, enterprise bool) error {
	u, err := url.Parse(origin)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Path != "" || u.Scheme != "https" && !(u.Scheme == "http" && !enterprise && net.ParseIP(u.Hostname()).IsLoopback()) {
		return errors.New("expected HTTPS service origin or local HTTP test origin")
	}
	transport := &http.Transport{TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS13}}
	defer transport.CloseIdleConnections()
	if enterprise {
		cert, err := tls.LoadX509KeyPair(os.Getenv("KIMEPOP_PROBE_CERT"), os.Getenv("KIMEPOP_PROBE_KEY"))
		pem, readErr := os.ReadFile(os.Getenv("KIMEPOP_PROBE_CA"))
		pool := x509.NewCertPool()
		if err != nil || readErr != nil || !pool.AppendCertsFromPEM(pem) {
			return errors.New("configure mutual TLS for release probes")
		}
		transport.TLSClientConfig.RootCAs = pool
		transport.TLSClientConfig.Certificates = []tls.Certificate{cert}
	}
	client := http.Client{Transport: transport, Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for _, path := range []string{"/health", "/ready"} {
		request, err := http.NewRequestWithContext(ctx, "GET", origin+path, nil)
		if err != nil {
			return err
		}
		request.Header.Set("Cache-Control", "no-cache")
		response, err := client.Do(request)
		if err != nil {
			return errors.New("service probe unavailable")
		}
		raw, err := io.ReadAll(io.LimitReader(response.Body, 4097))
		response.Body.Close()
		var body map[string]json.RawMessage
		if err != nil || len(raw) > 4096 || response.StatusCode != 200 || m.Commit == "" || len(response.Header.Values("X-Kimepop-Revision")) != 1 || response.Header.Get("X-Kimepop-Revision") != m.Commit || schema.CheckJSON(raw) != nil || json.Unmarshal(raw, &body) != nil || string(body["success"]) != "true" {
			return errors.New("service status or revision mismatch on " + path)
		}
	}
	if enterprise {
		return requireClientAuth(ctx, origin, transport.TLSClientConfig)
	}
	return nil
}

// Probe a separate connection without a client certificate. Only the explicit
// TLS 1.3 certificate_required alert proves the server refused anonymous TLS.
// A timeout, a reset or even an HTTP denial is insufficient.
func requireClientAuth(ctx context.Context, origin string, config *tls.Config) error {
	anonymous := config.Clone()
	anonymous.Certificates = nil
	transport := &http.Transport{TLSClientConfig: anonymous, DisableKeepAlives: true}
	defer transport.CloseIdleConnections()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+"/health", nil)
	if err != nil {
		return err
	}
	response, err := transport.RoundTrip(req)
	if response != nil {
		response.Body.Close()
	}
	var remote *net.OpError
	// The TCP TLS stack exposes the peer's alert as an unexported error.
	const certificateRequired tls.AlertError = 116
	if errors.As(err, &remote) && remote.Op == "remote error" && remote.Err != nil && remote.Err.Error() == certificateRequired.Error() {
		return nil
	}
	return errors.New("cannot confirm mandatory client certificates")
}
