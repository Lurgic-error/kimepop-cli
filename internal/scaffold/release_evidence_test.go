package scaffold

import (
	"crypto/ed25519"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/release"
)

func TestReleaseEvidence(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "inventory", "--db", "sqlite")
	t.Chdir("inventory")
	run(t, true, "m", "ticket", "--fields", "title:string!")
	run(t, true, "migrate", "create", "initial")
	git := func(args ...string) string {
		t.Helper()
		c := exec.Command("git", args...)
		c.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1")
		data, err := c.CombinedOutput()
		if err != nil {
			t.Fatal(err, string(data))
		}
		return strings.TrimSpace(string(data))
	}
	git("init", "-q")
	git("add", ".")
	git("-c", "user.name=Example", "-c", "user.email=synthetic@example.invalid", "commit", "-qm", "synthetic")
	commit := git("rev-parse", "HEAD")
	pub, key, _ := ed25519.GenerateKey(nil)
	t.Setenv("KIMEPOP_RELEASE_KEY", base64.StdEncoding.EncodeToString(pub))
	t.Setenv("KIMEPOP_RELEASE_SIGNING_SEED", base64.StdEncoding.EncodeToString(key.Seed()))
	dir := filepath.Join(t.TempDir(), "release")
	run(t, false, "release", "build", "latest", dir)
	run(t, true, "release", "build", "v1.2.3", dir, "--dry-run")
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("preview wrote output")
	}
	git("update-index", "--assume-unchanged", "main.go")
	original := read(t, "main.go")
	write(t, "main.go", original+"\n// hidden local edit\n")
	run(t, false, "release", "build", "v1.2.3", dir, "--dry-run")
	write(t, "main.go", original)
	git("update-index", "--no-assume-unchanged", "main.go")
	write(t, "untracked.go", "package main")
	run(t, false, "release", "build", "v1.2.3", dir)
	if err := os.Remove("untracked.go"); err != nil {
		t.Fatal(err)
	}
	run(t, true, "release", "build", "v1.2.3", dir)
	run(t, false, "release", "build", "v1.2.3", dir)
	manifest := read(t, filepath.Join(dir, "release.json"))
	mustContain(t, manifest, commit, "v1.2.3", "inventory", "sourceSHA256", "binarySHA256", "go test", "go vet")
	mustContain(t, read(t, filepath.Join(dir, "sources.json")), "main.go", "internal/modules/ticket/hooks.go")
	sbom := read(t, filepath.Join(dir, "sbom.cdx.json"))
	mustContain(t, sbom, "CycloneDX", "pgx", "sqlite")
	if !json.Valid([]byte(manifest)) || !json.Valid([]byte(sbom)) || strings.Contains(manifest, os.Getenv("KIMEPOP_RELEASE_SIGNING_SEED")) {
		t.Fatal("invalid evidence")
	}
	run(t, true, "release", "verify", dir)
	t.Setenv("DATABASE_URL", filepath.Join(t.TempDir(), "db.sqlite"))
	t.Setenv("APP_ENV", "development")
	t.Setenv("AUTH_MODE", "dev")
	run(t, false, "release", "preflight", dir)
	run(t, true, "migrate", "apply")
	t.Setenv("DB_DRIVER", "postgres")
	run(t, false, "release", "preflight", dir)
	t.Setenv("DB_DRIVER", "sqlite")
	run(t, true, "release", "preflight", dir)
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Kimepop-Revision", "wrong")
		w.Write([]byte(`{"success":true}`))
	}))
	defer bad.Close()
	run(t, false, "release", "post-deploy", dir, bad.URL)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	listener.Close()
	t.Setenv("KIMEPOP_RELEASE_SIGNING_SEED", "")
	t.Setenv("PORT", strings.Split(address, ":")[1])
	c := exec.Command(filepath.Join(dir, "api"))
	if err = c.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { c.Process.Kill(); c.Wait() }()
	for range 120 {
		response, err := http.Get("http://" + address + "/ready")
		if err == nil {
			response.Body.Close()
			break
		}
		time.Sleep(time.Millisecond * 100)
	}
	for _, op := range []string{"smoke", "post-deploy", "post-rollback"} {
		mustContain(t, run(t, true, "release", op, dir, "http://"+address), op, commit)
	}
	for _, name := range []string{"api", "sources.json", "sbom.cdx.json", "release.json", "signature"} {
		file := filepath.Join(dir, name)
		before := read(t, file)
		write(t, file, before+"x")
		run(t, false, "release", "verify", dir)
		write(t, file, before)
	}
	run(t, true, "release", "verify", dir)
	write(t, "main.go", read(t, "main.go")+"\n// drift\n")
	run(t, false, "release", "verify", dir)
	t.Setenv("KIMEPOP_RELEASE_KEY", "")
	run(t, false, "release", "verify", dir)
}

func TestEnterpriseReleaseProbe(t *testing.T) {
	t.Chdir(t.TempDir())
	cert, roots := credentials(t)
	t.Setenv("KIMEPOP_PROBE_CA", "cert.pem")
	t.Setenv("KIMEPOP_PROBE_KEY", "key.pem")
	t.Setenv("KIMEPOP_PROBE_CERT", "cert.pem")
	artifact := release.Manifest{Commit: strings.Repeat("a", 40)}
	for _, body := range []string{`{"success":true}`, `{"success":false,"Success":true}`, `{"Success":true}`, `{"success":true,"success":true}`, `{"success":null}`} {
		srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if len(r.TLS.VerifiedChains) == 0 {
				t.Error("client certificate missing")
			}
			w.Header().Set("X-Kimepop-Revision", artifact.Commit)
			if r.URL.Path == "/health" {
				w.Write([]byte(`{"success":true}`))
				return
			}
			if r.URL.Path != "/ready" {
				t.Error(r.URL.Path)
			}
			w.Write([]byte(body))
		}))
		srv.TLS = &tls.Config{Certificates: []tls.Certificate{cert}, ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: roots, MinVersion: tls.VersionTLS13}
		srv.StartTLS()
		err := artifact.Probe(t.Context(), srv.URL, true)
		srv.Close()
		if (err == nil) != (body == `{"success":true}`) {
			t.Error("incorrect readiness result", body, err)
		}
	}
	if artifact.Probe(t.Context(), "http://127.0.0.1", true) == nil {
		t.Error("enterprise plaintext accepted")
	}
}
