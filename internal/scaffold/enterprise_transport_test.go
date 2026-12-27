package scaffold

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
)

// Exercise an actual generated binary with a temporary trust root. No
// production keys, listeners on external interfaces or real broker required.
func TestEnterpriseProcess(t *testing.T) {
	testEnterpriseProcess(t, false)
}

func TestWorkspaceProcess(t *testing.T) {
	testEnterpriseProcess(t, true)
}

func testEnterpriseProcess(t *testing.T, workspace bool) {
	if testing.Short() {
		t.Skip("builds and launches generated service")
	}
	t.Chdir(t.TempDir())
	if workspace {
		prepareWorkspaceProcess(t)
	} else {
		run(t, true, "new", "pricing", "--enterprise", "--db", "sqlite")
		t.Chdir("pricing")
		run(t, true, "m", "price", "--fields", "name:string!")
	}
	rules := "internal/domain/price/rules.go"
	write(t, rules, strings.Replace(read(t, rules), "return permitByDefault", `return actor["tenantId"]=="north"`, 1))
	run(t, true, "generate")
	cmd := exec.Command("go", "build", "-o", "service", ".")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s", out)
	}
	cert, roots := credentials(t)
	msg := make(chan application.Message, 64)
	vaultToken := rand.Text()
	reports := make(chan []byte, 2)
	keys := make(chan string, 2)
	broker := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/transit/decrypt/private" && r.Header.Get("X-Vault-Token") == vaultToken {
			key := make([]byte, 32)
			rand.Read(key)
			ring, _ := json.Marshal(map[string]any{"Active": "one", "Keys": map[string][]byte{"one": key}})
			json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"plaintext": ring}})
			return
		}
		if r.URL.Path == "/security" {
			body, _ := io.ReadAll(io.LimitReader(r.Body, 131074))
			keys <- r.Header.Get("Idempotency-Key")
			reports <- body
			w.WriteHeader(202)
			return
		}
		var m application.Message
		if err := json.NewDecoder(r.Body).Decode(&m); err != nil || m.EventID != r.Header.Get("Idempotency-Key") || m.TenantID != "north" || m.Name != "PRICE_CREATED" {
			w.WriteHeader(400)
			return
		}
		msg <- m
		w.WriteHeader(202)
	}))
	broker.TLS = &tls.Config{Certificates: []tls.Certificate{cert}, ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: roots, MinVersion: tls.VersionTLS13}
	broker.StartTLS()
	defer broker.Close()
	pub, priv, _ := ed25519.GenerateKey(nil)
	keyset, _ := json.Marshal(map[string]string{"primary": base64.RawURLEncoding.EncodeToString(pub)})
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	host := listener.Addr().String()
	listener.Close()
	env := append(os.Environ(), "HOST=127.0.0.1", "PORT="+strings.Split(host, ":")[1], "DB_DRIVER=sqlite", "DATABASE_URL=service.db", "TRUST_PROXY=", "API_PREFIX=", "AUTH_MODE=jwt", "TENANT_ID=north", "JWT_PUBLIC_KEYS="+string(keyset), "JWT_ISSUER=test", "JWT_AUDIENCE=pricing", "SERVICE_PURPOSE=pricing", "TLS_CERT_FILE=cert.pem", "TLS_KEY_FILE=key.pem", "TLS_CA_FILE=cert.pem", "OUTBOX_URL="+broker.URL)
	client := &http.Client{Timeout: 4 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, Certificates: []tls.Certificate{cert}}}}
	defer client.CloseIdleConnections()
	start := func(args ...string) func() {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		p := exec.CommandContext(ctx, "./service", args...)
		p.Env = env
		var log bytes.Buffer
		p.Stderr = &log
		if err := p.Start(); err != nil {
			cancel()
			t.Fatal(err)
		}
		stop := sync.OnceFunc(func() {
			p.Process.Signal(os.Interrupt)
			if err := p.Wait(); err != nil {
				t.Errorf("service stopped: %v %s", err, log.String())
			}
			cancel()
		})
		t.Cleanup(stop)
		return stop
	}
	ready := func() {
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			resp, err := client.Get("https://" + host + "/ready")
			if err == nil {
				resp.Body.Close()
				if resp.StatusCode == 200 {
					return
				}
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Fatal("service did not become ready")
	}
	stop := start()
	ready()
	untrusted := http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots}}}
	if res, err := untrusted.Get("https://" + host + "/ready"); err == nil {
		res.Body.Close()
		t.Fatal("accepted missing client certificate")
	}
	now := time.Now().Unix()
	tok := jwt.NewWithClaims(jwt.SigningMethodEdDSA, jwt.MapClaims{"iat": now, "exp": now + 300, "sub": "maker", "jti": "contract", "principalType": "human", "amr": []string{"mfa"}, "permissions": []string{"price:create", "price:read"}, "tenantId": "north", "purpose": "pricing", "iss": "test", "aud": "pricing"})
	tok.Header["kid"] = "primary"
	signed, err := tok.SignedString(priv)
	if err != nil {
		t.Fatal(err)
	}
	call := func(verb, path, body string, want int) bool {
		req, _ := http.NewRequest(verb, "https://"+host+"/api/v1/prices"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+signed)
		req.Header.Set("X-Correlation-ID", "synthetic-trace")
		res, err := client.Do(req)
		if err != nil {
			return false
		}
		defer res.Body.Close()
		_, err = io.Copy(io.Discard, res.Body)
		if err != nil || res.StatusCode != want {
			t.Logf("expected %d, got %d, %v", want, res.StatusCode, err)
		}
		return err == nil && res.StatusCode == want
	}
	if workspace {
		for path, want := range map[string]int{"/v2/prices/abc": 204, "/v2/prices/other": 403, "/v2/unbound": 403} {
			req, _ := http.NewRequest("GET", "https://"+host+path, nil)
			req.Header.Set("Authorization", "Bearer "+signed)
			res, e := client.Do(req)
			if e != nil {
				t.Fatal(e)
			}
			res.Body.Close()
			if res.StatusCode != want {
				t.Fatalf("%s: %d", path, res.StatusCode)
			}
			t.Log(path, res.StatusCode)
		}
	}
	if !call("POST", "", `{"name":"price"}`, 201) {
		t.Fatal("create")
	}
	stop()
	if !workspace {
		for _, allowed := range []bool{false, true} {
			grants := []string{"price:read", "price:archive"}
			if allowed {
				grants = append(grants, "retention:archive")
			}
			job := jwt.NewWithClaims(jwt.SigningMethodEdDSA, jwt.MapClaims{"iat": now, "exp": now + 300, "sub": "keeper", "jti": "job", "principalType": "service", "permissions": grants, "tenantId": "north", "purpose": "pricing", "iss": "test", "aud": "pricing"})
			job.Header["kid"] = "primary"
			token, err := job.SignedString(priv)
			if err != nil {
				t.Fatal(err)
			}
			sweep := exec.Command("./service", "retention-archive")
			sweep.Env = append(env, "SERVICE_SUBJECTS=keeper", `KIMEPOP_RETENTION_ARCHIVE={"service":"keeper","module":"price","days":90}`)
			sweep.Stdin = strings.NewReader(token)
			if err := sweep.Run(); (err == nil) != allowed {
				t.Fatal("incorrect retention result", err)
			}
		}
	}
	configure := exec.Command("./service", "tenant-config")
	configure.Env = env
	configure.Stdin = strings.NewReader(`{"tenant":"north","service":"pricing","operator":"support","state":"active","version":1,"reason":"SET-123","recordLimit":10}`)
	if err := configure.Run(); err != nil {
		t.Fatal("tenant provisioning", err)
	}
	info := exec.Command("./service", "tenant-show")
	info.Env = env
	if data, err := info.Output(); err != nil || !bytes.Contains(data, []byte(`"records":1`)) {
		t.Fatal("tenant usage", err)
	}
	verifyKey, signingKey, _ := ed25519.GenerateKey(nil)
	evidence := exec.Command("./service", "audit-evidence")
	evidence.Env = append(env, "KIMEPOP_AUDIT_SIGNING_KEY="+base64.StdEncoding.EncodeToString(signingKey.Seed()))
	signedReport, err := evidence.Output()
	if err != nil || !bytes.Contains(signedReport, []byte(`"configurationChanges":1`)) {
		t.Fatal("report unavailable", err)
	}
	var last string
	for i := range 2 {
		report := exec.Command("./service", "security-report")
		report.Env = append(evidence.Env, "KIMEPOP_SECURITY_URL="+broker.URL+"/security")
		if err := report.Run(); err != nil {
			t.Fatal("central security report failed", err)
		}
		select {
		case body := <-reports:
			key := <-keys
			if !bytes.Equal(bytes.TrimSpace(signedReport), body) || key == "" || i == 1 && last != key {
				t.Fatal("incorrect security payload or replay identity")
			}
			last = key
		case <-time.After(2 * time.Second):
			t.Fatal("missing security report")
		}
	}
	failReport := exec.Command("./service", "security-report")
	failReport.Env = append(evidence.Env, "KIMEPOP_SECURITY_URL="+broker.URL+"/reject")
	if failReport.Run() == nil {
		t.Fatal("ignored rejection")
	}
	check := exec.Command("./service", "audit-check-evidence")
	check.Env = append(env, "KIMEPOP_AUDIT_VERIFY_KEY="+base64.StdEncoding.EncodeToString(verifyKey))
	check.Stdin = bytes.NewReader(signedReport)
	if err = check.Run(); err != nil {
		t.Fatal("report invalid", err)
	}
	for _, token := range []string{"denied", vaultToken} {
		vault := exec.Command("./service", "audit-checkpoint")
		vault.Env = append(env, "KIMEPOP_VAULT_ADDR="+broker.URL, "KIMEPOP_VAULT_KEY=private", "KIMEPOP_VAULT_CIPHERTEXT=vault:v1:test", "KIMEPOP_VAULT_TOKEN="+token)
		if err := vault.Run(); (err == nil) != (token == vaultToken) {
			t.Fatal("incorrect Vault startup result", err)
		}
	}
	checkpoint := exec.Command("./service", "audit-checkpoint")
	checkpoint.Env = env
	proof, err := checkpoint.Output()
	if err != nil || len(proof) == 0 {
		t.Fatal("audit checkpoint", err)
	}
	// Snapshot the quiescent service, restore it to a fresh path, then deliver
	// a notification that was committed before the first process stopped.
	raw, err := os.ReadFile("service.db")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile("restored.db", raw, 0600); err != nil {
		t.Fatal(err)
	}
	env = append(env, "DATABASE_URL=restored.db")
	verify := exec.Command("./service", "audit-verify")
	verify.Env = env
	verify.Stdin = strings.NewReader(string(proof))
	if err := verify.Run(); err != nil {
		t.Fatal("restored audit verification", err)
	}
	stop = start()
	ready()
	worker := start("outbox-worker")
	var m application.Message
	select {
	case m = <-msg:
	case <-time.After(12 * time.Second):
		t.Fatal("no delivery after restore")
	}
	encoded, _ := json.Marshal(m)
	if !strings.Contains(string(encoded), `"correlationId":"synthetic-trace"`) {
		t.Fatal("missing cross-service correlation")
	}
	if m.ID == "" || !call("GET", "/"+m.ID, "", 200) {
		t.Fatal("restored record missing")
	}
	worker()
	const n = 128
	var failed atomic.Int32
	var wg sync.WaitGroup
	from := time.Now()
	for range 8 {
		wg.Go(func() {
			for range n / 8 {
				if !call("GET", "/"+m.ID, "", 200) {
					failed.Add(1)
				}
			}
		})
	}
	wg.Wait()
	if failed.Load() != 0 {
		t.Fatalf("%d failed reads", failed.Load())
	}
	t.Logf("restored service, %d mTLS reads, 8 clients, %v", n, time.Since(from))
	revoke := exec.Command("./service", "revoke", "contract")
	revoke.Env = env
	if err := revoke.Run(); err != nil || !call("GET", "/"+m.ID, "", 401) {
		t.Fatal("cross-process revocation", err)
	}
	stop()
}

func credentials(t *testing.T) (tls.Certificate, *x509.CertPool) {
	t.Helper()
	pub, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	cert := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), BasicConstraintsValid: true, IsCA: true, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth, x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, pub, key)
	if err != nil {
		t.Fatal(err)
	}
	k, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	for label, block := range map[string]*pem.Block{"cert": {Type: "CERTIFICATE", Bytes: der}, "key": {Type: "PRIVATE KEY", Bytes: k}} {
		if err := os.WriteFile(fmt.Sprintf("%s.pem", label), pem.EncodeToMemory(block), 0600); err != nil {
			t.Fatal(err)
		}
	}
	pair, err := tls.LoadX509KeyPair("cert.pem", "key.pem")
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(pair.Leaf)
	return pair, roots
}
