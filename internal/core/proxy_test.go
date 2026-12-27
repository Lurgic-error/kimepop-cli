package core

import (
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
)

// Exercise the real HTTP boundary by observing the post-middleware client
// address. The login limiter and authentication audit share that address.
func TestTrustProxy(t *testing.T) {
	for _, tc := range []struct{ config, want string }{
		{"", "127.0.0.1"}, {"false", "127.0.0.1"}, {"False", "127.0.0.1"}, {"loopback", "10.2.0.4"},
		{"1", "10.2.0.4"}, {"2", "192.0.2.3"}, {"10.0.0.0/8", "127.0.0.1"}, {"127.0.0.1/32,10.0.0.0/8", "192.0.2.3"},
		{"bad", "127.0.0.1"}, {"true", "192.0.2.3"}, {"TRUE", "192.0.2.3"},
	} {
		t.Run(tc.config, func(t *testing.T) {
			t.Setenv("TRUST_PROXY", tc.config)
			var got string
			h := middleware(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got, _, _ = net.SplitHostPort(r.RemoteAddr) }))
			r := httptest.NewRequest("GET", "/", nil)
			r.RemoteAddr = "127.0.0.1:8443"
			r.Header.Set("X-Forwarded-For", "192.0.2.3, 10.2.0.4")
			h.ServeHTTP(httptest.NewRecorder(), r)
			if got != tc.want {
				t.Errorf("got %s want %s", got, tc.want)
			}
		})
	}
}
