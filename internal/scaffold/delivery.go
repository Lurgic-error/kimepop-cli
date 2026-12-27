package scaffold

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

func deliveryFiles(files plan) {
	get := func(name string) []byte { return asset(projectAssets + "delivery/" + name) }
	for _, n := range []string{"recovery.md", "backup.sh", "backup.service", "backup.timer", "pitr.sh"} {
		files["deploy/"+n] = file{get(n), true}
	}
	files["config/README.md"] = file{get("settings.md"), true}
	for _, env := range []string{"development", "production"} {
		files["config/"+env+".json"] = file{pretty(object{"environment": env, "revision": 1, "flags": object{"preview": 0}}), true}
	}
	files["config/schema.json"] = file{pretty(object{"type": "object", "required": []string{"environment", "revision", "flags"}, "additionalProperties": false, "properties": object{
		"environment": object{"type": "string", "pattern": "^[a-z][a-z0-9._-]{0,63}$"},
		"revision":    object{"type": "integer", "minimum": 1},
		"flags":       object{"type": "object", "propertyNames": object{"pattern": "^[a-z][a-z0-9._-]{0,63}$"}, "additionalProperties": object{"type": "integer", "minimum": 0, "maximum": 100}},
	}}), true}
	for path, name := range map[string]string{"Dockerfile": "Dockerfile", ".dockerignore": "ignore", "compose.api.yaml": "compose.api.yaml", "deploy/api.service": "api.service", "deploy/rollback.sh": "rollback.sh"} {
		files[path] = file{get(name), true}
	}
	for _, track := range []string{"blue", "green", "canary"} {
		dir := "deploy/" + track + "/"
		name := "api"
		data := get("base.yaml")
		if track == "canary" {
			name = "api-canary"
			data = append(bytes.Clone(data), get("canary.yaml")...)
		}
		files[dir+"resources.yaml"] = file{[]byte(strings.NewReplacer("TRACK", track, "SERVICE", name).Replace(string(data))), true}
		files[dir+"kustomization.yaml"] = file{[]byte("apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources: [resources.yaml]\n"), true}
	}
}

func (w workspacePlan) applications() []byte {
	apps := object{}
	for _, s := range w.services {
		if s.spec.Runtime != "go" || s.spec.Database != "postgres" {
			continue
		}
		name := strings.ToLower(s.spec.Name)
		db := "db-" + name
		prefix := "${KIMEPOP_" + strings.ToUpper(strings.ReplaceAll(name, "-", "_"))
		apps[name] = object{"build": "./services/" + s.spec.Name, "read_only": true, "cap_drop": []string{"ALL"}, "networks": []string{db}, "depends_on": []string{db}, "restart": "on-failure:5", "ports": []string{"127.0.0.1::3000"}, "env_file": []string{prefix + "_ENV:?Set private identity settings file}"}, "volumes": []string{prefix + "_TLS:?Set service certificate directory}:/tls:ro"}, "environment": object{"HOST": "0.0.0.0", "DB_DRIVER": "postgres", "DATABASE_URL": "host=" + db + " user=postgres dbname=" + s.spec.DatabaseName + " sslmode=disable", "PGPASSWORD": prefix + "_PASSWORD:?Set a separate local database password}", "TLS_CERT_FILE": "/tls/tls.crt", "TLS_CA_FILE": "/tls/ca.crt", "TLS_KEY_FILE": "/tls/tls.key"}}
	}
	return pretty(object{"services": apps})
}

var param = regexp.MustCompile(`^\{[^{}]+\}$`)

func routeRegex(path string) string {
	parts := strings.Split(path, "/")
	for i, s := range parts {
		if param.MatchString(s) {
			parts[i] = "[^/]+"
		} else {
			parts[i] = regexp.QuoteMeta(s)
		}
	}
	return "^" + strings.Join(parts, "/") + "$"
}

// Only contracted gateway operations are reachable. Service-side authentication
// and object policy remain mandatory behind each proxy.
func (w workspacePlan) gateways() map[string][]byte {
	var kong, envoy, rules []object
	routers, backends := object{}, object{}
	var nginx strings.Builder
	nginx.WriteString(`limit_req_zone $binary_remote_addr zone=clients:10m rate=30r/s;
log_format operations '$request_method $status $request_time';
server {
 listen 443 ssl;
 ssl_certificate /tls/server.crt;
 ssl_certificate_key /tls/server.key;
 ssl_client_certificate /tls/ca.crt;
 ssl_verify_client on;
 proxy_ssl_certificate /tls/client.crt;
 proxy_ssl_certificate_key /tls/client.key;
 proxy_ssl_trusted_certificate /tls/ca.crt;
 proxy_ssl_verify on;
 proxy_ssl_server_name on;
 access_log /dev/stdout operations;
 client_max_body_size 8m;
 limit_req zone=clients burst=20 nodelay;
 location / { return 404; }
`)
	type endpoint struct {
		method, service string
		protected       bool
	}
	groups := map[string][]endpoint{}
	var order []string
	for i, r := range w.routes {
		if r.Private {
			continue
		}
		name := fmt.Sprintf("route-%d", i)
		svc := strings.ToLower(r.Service)
		path := routeRegex(r.Path)
		url := "https://" + svc + ":3000"
		if groups[path] == nil {
			order = append(order, path)
		}
		groups[path] = append(groups[path], endpoint{r.Method, svc, !r.Anonymous})
		kong = append(kong, object{"name": name, "url": url, "tls_verify": true, "routes": []object{{"name": name, "protocols": []string{"https"}, "methods": []string{r.Method}, "paths": []string{"~" + path}, "strip_path": false}}})
		envoy = append(envoy, object{"match": object{"safe_regex": object{"regex": path}, "headers": []object{{"name": ":method", "string_match": object{"exact": r.Method}}}}, "route": object{"cluster": svc}})
		routers[name] = object{"rule": fmt.Sprintf("Method(%q) && PathRegexp(%q)", r.Method, path), "service": svc, "tls": object{}, "middlewares": []string{"limit", "size"}}
		backends[svc] = object{"loadBalancer": object{"servers": []object{{"url": url}}}}
		rules = append(rules, object{"matches": []object{{"method": r.Method, "path": object{"type": "RegularExpression", "value": path}}}, "backendRefs": []object{{"name": svc, "port": 3000}}})
	}
	for _, path := range order {
		fmt.Fprintf(&nginx, " location ~ %q {\n  set $upstream '';\n  set $protected 0;\n", path)
		for _, ep := range groups[path] {
			fmt.Fprintf(&nginx, "  if ($request_method = %s) { set $upstream %s; ", ep.method, ep.service)
			if ep.protected {
				nginx.WriteString("set $protected 1; ")
			}
			nginx.WriteString("}\n")
		}
		nginx.WriteString(`  if ($upstream = '') { return 405; }
  set $check "$protected:$http_authorization";
  if ($check ~* "^1:(?!Bearer [^ ]+$)") { return 401; }
  proxy_set_header Authorization $http_authorization;
  proxy_ssl_name $upstream;
  proxy_pass https://$upstream:3000;
 }
`)
	}
	nginx.WriteString("}\n")
	return map[string][]byte{
		"nginx.conf":     []byte(nginx.String()),
		"kong.json":      pretty(object{"_format_version": "3.0", "services": kong}),
		"envoy.json":     pretty(object{"name": "api", "virtual_hosts": []object{{"name": "api", "domains": []string{"*"}, "routes": envoy}}}),
		"traefik.json":   pretty(object{"http": object{"routers": routers, "services": backends, "middlewares": object{"limit": object{"rateLimit": object{"average": 30, "burst": 20}}, "size": object{"buffering": object{"maxRequestBodyBytes": 8388608}}}}}),
		"httproute.json": pretty(object{"apiVersion": "gateway.networking.k8s.io/v1", "kind": "HTTPRoute", "metadata": object{"name": "api"}, "spec": object{"parentRefs": []object{{"name": "internal", "sectionName": "https"}}, "rules": rules}}),
	}
}

func verifyGateway(dir string) error {
	base, err := readRelease(dir)
	if err != nil {
		return err
	}
	if base.Files["gateway/nginx.conf"] == "" {
		return nil
	}
	hashes, err := workspaceHashes(dir)
	if err != nil {
		return err
	}
	for path, want := range base.Files {
		if (strings.HasPrefix(path, "gateway/") || path == "routes.json") && hashes[path] != want {
			return fmt.Errorf("gateway drift in %s", path)
		}
	}
	for path := range hashes {
		if strings.HasPrefix(path, "gateway/") && base.Files[path] == "" {
			return fmt.Errorf("unexpected gateway file %s", path)
		}
	}
	return nil
}
func (w workspacePlan) writeGateway(root string) error {
	dir := filepath.Join(root, "gateway")
	if err := os.Mkdir(dir, 0755); err != nil {
		return err
	}
	for path, b := range w.gateways() {
		if err := os.WriteFile(filepath.Join(dir, path), b, 0644); err != nil {
			return err
		}
	}
	return nil
}
