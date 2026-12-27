package scaffold

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/release"
)

func TestReleaseProbeRequiresClientCertificateEnforcement(t *testing.T) {
	t.Chdir(t.TempDir())
	cert, roots := credentials(t)
	t.Setenv("KIMEPOP_PROBE_CA", "cert.pem")
	t.Setenv("KIMEPOP_PROBE_KEY", "key.pem")
	t.Setenv("KIMEPOP_PROBE_CERT", "cert.pem")
	artifact := release.Manifest{Commit: strings.Repeat("a", 40)}
	for _, policy := range []tls.ClientAuthType{tls.NoClientCert, tls.VerifyClientCertIfGiven, tls.RequireAndVerifyClientCert} {
		t.Run(policy.String(), func(t *testing.T) {
			srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("X-Kimepop-Revision", artifact.Commit)
				w.Write([]byte(`{"success":true}`))
			}))
			srv.TLS = &tls.Config{Certificates: []tls.Certificate{cert}, ClientAuth: policy, ClientCAs: roots, MinVersion: tls.VersionTLS13}
			srv.StartTLS()
			defer srv.Close()
			err := artifact.Probe(t.Context(), srv.URL, true)
			if (err == nil) != (policy == tls.RequireAndVerifyClientCert) {
				t.Fatalf("incorrect TLS enforcement verdict: %v", err)
			}
			if err := artifact.Probe(t.Context(), srv.URL, false); err == nil {
				t.Fatal("unexpected CA trust without explicit roots")
			}
		})
	}
}
