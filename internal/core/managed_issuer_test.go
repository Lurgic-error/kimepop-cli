package core

import (
	"crypto/rand"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
)

// A private socket can explicitly report an unlinked external issuer. No
// response, empty JSON, or a session the consumer cannot verify must fail closed.
func TestManagedIssuerStatus(t *testing.T) {
	// Keep the socket name within the Unix path limit on macOS.
	dir, err := os.MkdirTemp("", "iam-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	socket := filepath.Join(dir, "s")
	ln, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	raw := rand.Text()
	var status, count atomic.Int32
	s := http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		if r.Method != "GET" || r.URL.RequestURI() != "/session" || r.Header.Get("Authorization") != "Bearer "+raw {
			t.Error("unexpected verification request")
		}
		code := int(status.Load())
		w.WriteHeader(code)
		if code == http.StatusOK {
			fmt.Fprint(w, "null")
		}
	})}
	go s.Serve(ln)
	defer s.Close()
	t.Setenv("TENANT_ID", "east")
	t.Setenv("SERVICE_PURPOSE", "billing")
	t.Setenv("KIMEPOP_CONSOLE_IAM", socket)
	t.Setenv("KIMEPOP_IAM_ORIGIN", "")
	a := Auth{Issuer: "iam", Audience: "consumer"}
	claims := Record{"userId": "reader"}
	grants := []string{"invoice:read"}
	check := func(want bool) {
		t.Helper()
		user, allowed, err := confirmIssuer(t.Context(), a, raw, claims, grants)
		if want {
			if err != nil || user["userId"] != "reader" || !slices.Equal(allowed, grants) {
				t.Error("no-link sentinel lost the verified external identity")
			}
		} else if err == nil || len(allowed) != 0 || len(user) != 0 {
			t.Error("accepted an unverified identity")
		}
	}
	status.Store(http.StatusOK)
	check(false)
	status.Store(http.StatusNoContent)
	check(true)
	claims = Record{"userId": "reader", "kpSession": true, "sid": "active", "kpTenant": "east", "kpPurpose": "billing"}
	check(false)
	t.Setenv("KIMEPOP_IAM_ORIGIN", "https://issuer.invalid")
	check(false)
	if count.Load() != 3 {
		t.Error("verification retried or used conflicting destinations")
	}
}
