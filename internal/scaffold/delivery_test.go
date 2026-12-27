package scaffold

import (
	"encoding/json"
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestDeliveryOverlays(t *testing.T) {
	startProject(t)
	mustContain(t, read(t, "Dockerfile"), "FROM golang:", "FROM scratch", "USER 65532", "COPY --from=")
	mustContain(t, read(t, ".dockerignore"), "*", "!main.go", "!internal/")
	mustContain(t, read(t, "deploy/api.service"), "NoNewPrivileges=true", "EnvironmentFile=", "DynamicUser=true")
	for _, overlay := range []string{"blue", "green", "canary"} {
		b, err := exec.Command("kubectl", "kustomize", "deploy/"+overlay).CombinedOutput()
		if err != nil {
			t.Fatal(err, string(b))
		}
		mustContain(t, string(b), "kind: Deployment", "kind: Service", "runAsNonRoot: true", "secretRef:", "track: "+overlay)
		if overlay == "canary" {
			mustContain(t, string(b), "weight: 5", "weight: 95")
		}
	}
	if b, err := exec.Command("sh", "deploy/rollback.sh", "green", "--dry-run").CombinedOutput(); err != nil || !strings.Contains(string(b), "blue") {
		t.Error(string(b), err)
	}
	if exec.Command("sh", "deploy/rollback.sh", "unknown").Run() == nil {
		t.Fatal("invalid target")
	}
	t.Setenv("POSTGRES_PASSWORD", "fixture")
	t.Setenv("JWT_SECRET", strings.Repeat("x", 32))
	if b, err := exec.Command("docker", "compose", "-f", "compose.yaml", "-f", "compose.api.yaml", "config", "--services").CombinedOutput(); err != nil || !strings.Contains(string(b), "api") {
		t.Error(err, string(b))
	}
	write(t, "Dockerfile", "# owned")
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "Dockerfile") != "# owned" {
		t.Error("overwrote user Dockerfile")
	}
}
func TestGatewayBundles(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "services.json", strings.Replace(workspaceFixture, `"openapi"`, `"privateAPI":"private.json","openapi"`, 1))
	write(t, "rates.json", apiFixture)
	write(t, "private.json", strings.NewReplacer("price", "internalPrice", "/rates", "/secret").Replace(apiFixture))
	run(t, true, "workspace", "services.json", "tree")
	var app struct {
		Services map[string]struct {
			Networks []string
			Build    string
		}
	}
	if err := json.Unmarshal([]byte(read(t, "tree/compose.api.json")), &app); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"rates", "billing"} {
		s := app.Services[name]
		if s.Build != "./services/"+name || strings.Join(s.Networks, ",") != "db-"+name {
			t.Fatal(s)
		}
	}
	if len(app.Services) != 2 {
		t.Error("external service included")
	}
	for _, file := range []string{"kong.json", "envoy.json", "traefik.json", "nginx.conf", "httproute.json"} {
		data := read(t, "tree/gateway/"+file)
		if strings.Contains(data, "secret") || !strings.Contains(data, "/v1/rates") || !strings.Contains(data, "GET") || !strings.Contains(data, "rates") {
			t.Error(file, data)
		}
		if strings.HasSuffix(file, "json") && !json.Valid([]byte(data)) {
			t.Error(file)
		}
	}
	mustContain(t, read(t, "tree/gateway/nginx.conf"), "ssl_verify_client on", "proxy_ssl_verify on", "limit_req", "client_max_body_size", "access_log", "Authorization")
	run(t, true, "workspace", "verify", "tree", "--dry-run")
	if err := os.WriteFile("tree/gateway/kong.json", []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	run(t, false, "workspace", "verify", "tree", "--dry-run")
}

func TestSettingsExamples(t *testing.T) {
	startProject(t)
	for _, env := range []string{"development", "production"} {
		var v struct {
			Environment string
			Revision    int
		}
		if json.Unmarshal([]byte(read(t, "config/"+env+".json")), &v) != nil || v.Environment != env || v.Revision < 1 {
			t.Fatal(env)
		}
	}
	var schema struct{ Required []string }
	if json.Unmarshal([]byte(read(t, "config/schema.json")), &schema) != nil || len(schema.Required) != 3 {
		t.Error("missing schema")
	}
	mustContain(t, read(t, "config/README.md"), "KIMEPOP_SETTINGS", "SIGHUP", "JWT_SECRET_FILE")
}
