package exchange

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestRegistryExchange(t *testing.T) {
	now := time.Now()
	for _, kind := range []string{"rest", "soap"} {
		count := 0
		srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer synthetic" {
				t.Error("credentials")
			}
			count++
			if count == 1 {
				w.WriteHeader(503)
				return
			}
			if kind == "soap" {
				b, _ := io.ReadAll(r.Body)
				if !strings.Contains(string(b), "Envelope") {
					t.Error("SOAP request")
				}
				io.WriteString(w, "<Envelope><Body><Result><code> west </code></Result></Body></Envelope>")
			} else {
				io.WriteString(w, `{"code":" west "}`)
			}
		}))
		c := Connector{Kind: kind, Endpoint: srv.URL, Client: srv.Client(), Token: func(context.Context) (string, error) { return "synthetic", nil }, Fields: map[string]string{"code": "area"}, Interval: time.Hour, Attempts: 2, Jurisdiction: "TZ"}
		first, err := c.Run(t.Context(), "item", now)
		if err != nil || first["area"] != "west" || count != 2 || len(c.History) != 2 || !Reconcile(first, map[string]string{"area": "west"}) {
			t.Fatal(first, err, count)
		}
		if _, err = c.Run(t.Context(), "item", now); !errors.Is(err, ErrNotDue) {
			t.Fatal("schedule")
		}
		srv.Close()
	}
	if _, err := SFTPBatch("../remote", "file"); err == nil {
		t.Fatal("unsafe path")
	}
	if b, err := SFTPBatch("reports/day.xml", "incoming.xml"); err != nil || !strings.Contains(b, "get ") {
		t.Fatal("SFTP")
	}
}
func TestExchangeRecovery(t *testing.T) {
	var ok bool
	c := Connector{Kind: "rest", Interval: time.Hour, Attempts: 1, Fields: map[string]string{"name": "customer"}, Simulate: func(ctx context.Context, key string) (map[string]string, error) {
		if !ok {
			return nil, errors.New("offline")
		}
		return map[string]string{"name": "Person"}, nil
	}}
	at := time.Now()
	if _, err := c.Run(t.Context(), "42", at); err == nil {
		t.Error("offline")
	}
	ok = true
	if got, err := c.Recover(t.Context(), at.Add(time.Second)); err != nil || got["customer"] != "Person" {
		t.Fatal(got, err)
	}
	if _, err := c.Recover(t.Context(), at.Add(2*time.Second)); err == nil {
		t.Fatal("no pending job")
	}
}
func TestSFTPTransfer(t *testing.T) {
	server := ""
	for _, path := range []string{"/usr/libexec/sftp-server", "/usr/lib/openssh/sftp-server", "/usr/libexec/openssh/sftp-server"} {
		if _, err := os.Stat(path); err == nil {
			server = path
			break
		}
	}
	if server == "" {
		t.Fatal("local OpenSSH sftp-server required")
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile("fixture.xml", []byte("<example/>"), 0600); err != nil {
		t.Fatal(err)
	}
	batch, err := SFTPBatch("fixture.xml", "destination.xml")
	if err != nil {
		t.Fatal(err)
	}
	c := exec.Command("sftp", "-b", "-", "-D", server)
	c.Stdin = strings.NewReader(batch)
	if b, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
	if b, err := os.ReadFile("destination.xml"); err != nil || string(b) != "<example/>" {
		t.Fatal("missing download")
	}
}
