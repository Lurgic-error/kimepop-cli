// Loopback test harness. Trust only this run's disposable HTTPS server.
package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"github.com/Lurgic-error/kimepop-cli/internal/archive"
	"net/http"
	"os"
	"path/filepath"
)

func main() {
	bin, err := os.Executable()
	if err != nil || len(os.Args) != 5 || os.Args[1] != "archive" {
		os.Exit(2)
	}
	cert, err := os.ReadFile(filepath.Join(filepath.Dir(bin), "tls.pem"))
	pool := x509.NewCertPool()
	if err != nil || !pool.AppendCertsFromPEM(cert) {
		os.Exit(2)
	}
	tr := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}
	if archive.Run(context.Background(), os.Args[2:], os.Stdout, tr) != nil {
		os.Exit(1)
	}
}
