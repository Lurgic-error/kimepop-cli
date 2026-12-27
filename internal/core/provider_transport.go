package core

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// The private provider has a single operator-selected root. It must never
// inherit system roots, a proxy or the service's mutual TLS credentials.
func providerTransport(path string) (*http.Transport, error) {
	const limit = 64 << 10
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return nil, errProvider
	}
	before, err := os.Lstat(path)
	if err != nil || !before.Mode().IsRegular() || before.Size() < 1 || before.Size() > limit || before.Mode().Perm()&022 != 0 {
		return nil, errProvider
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, errProvider
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || !os.SameFile(before, info) || info.Mode() != before.Mode() {
		return nil, errProvider
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(data)) != before.Size() {
		return nil, errProvider
	}
	data = bytes.TrimSpace(data)
	if !bytes.HasPrefix(data, []byte("-----BEGIN CERTIFICATE-----")) || bytes.Count(data, []byte("-----BEGIN ")) != 1 {
		return nil, errProvider
	}
	block, rest := pem.Decode(data)
	if block == nil || block.Type != "CERTIFICATE" || len(block.Headers) != 0 || len(bytes.TrimSpace(rest)) != 0 {
		return nil, errProvider
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	now := time.Now()
	if err != nil || !cert.BasicConstraintsValid || !cert.IsCA || cert.KeyUsage&x509.KeyUsageCertSign == 0 ||
		len(cert.UnhandledCriticalExtensions) != 0 || now.Before(cert.NotBefore) || !now.Before(cert.NotAfter) {
		return nil, errProvider
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	return &http.Transport{
		TLSClientConfig:     &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS13},
		TLSHandshakeTimeout: 4 * time.Second, IdleConnTimeout: 30 * time.Second,
		MaxConnsPerHost: 16, MaxResponseHeaderBytes: 64 << 10,
	}, nil
}

// ProviderClient supplies only the explicitly configured discovery transport.
// Ordinary discovery without an override continues to use the default client.
func (p *DiscoveryPolicy) ProviderClient() *http.Client {
	if p == nil || p.transport == nil {
		return nil
	}
	return &http.Client{
		Transport: p.transport, Timeout: 4 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}
