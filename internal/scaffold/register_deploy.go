package scaffold

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
)

var deploymentName = regexp.MustCompile(`^[a-z]([a-z0-9-]{0,47}[a-z0-9])?$`)

func (w *workspacePlan) addDeployment(s servicePlan, d serviceDesign) error {
	if s.spec.Runtime != "go" {
		return nil
	}
	name := strings.ToLower(s.spec.Name)
	if !deploymentName.MatchString(name) {
		return fmt.Errorf("expected a DNS service name up to 49 characters for deployment: %s", name)
	}
	dir := "deploy/services/" + name + "/"
	roles := []string{"api"}
	if _, ok := s.files[commandDir+"jetstream.go"]; ok {
		roles = append(roles, "worker")
		var send, receive []string
		for _, r := range d.Broker {
			if r["Publisher"] == s.spec.Name {
				send = append(send, r["Subject"])
			} else {
				receive = append(receive, r["Subject"])
			}
		}
		slices.Sort(send)
		slices.Sort(receive)
		w.packages["deploy/broker/"+name+".json"] = pretty(object{"owner": s.spec.Name, "publish": send, "consume": receive})
	}
	for _, role := range roles {
		worker := role == "worker"
		target := name
		base := dir
		if worker {
			target += "-worker"
			base += "worker/"
		}
		for _, other := range w.services {
			if worker && strings.EqualFold(other.spec.Name, target) {
				return fmt.Errorf("worker name collision: %s", target)
			}
		}
		labels := object{"app.kubernetes.io/name": name, "app.kubernetes.io/component": role}
		pod := object{
			"automountServiceAccountToken": false,
			"securityContext":              object{"runAsNonRoot": true, "runAsUser": 65532, "seccompProfile": object{"type": "RuntimeDefault"}},
			"volumes":                      []object{{"name": "identity", "secret": object{"secretName": target + "-tls"}}},
		}
		env := []object{}
		for _, kv := range [][2]string{{"TLS_CERT_FILE", "/tls/tls.crt"}, {"TLS_CA_FILE", "/tls/ca.crt"}, {"TLS_KEY_FILE", "/tls/tls.key"}, {"DB_DRIVER", s.spec.Database}, {"OTEL_SERVICE_NAME", target}} {
			env = append(env, object{"name": kv[0], "value": kv[1]})
		}
		container := object{"name": role, "image": "registry.invalid/" + target + ":unreviewed",
			"securityContext": object{"allowPrivilegeEscalation": false, "readOnlyRootFilesystem": true, "capabilities": object{"drop": []string{"ALL"}}},
			"resources":       object{"requests": object{"cpu": "100m", "memory": "128Mi"}, "limits": object{"memory": "512Mi"}},
			"volumeMounts":    []object{{"name": "identity", "mountPath": "/tls", "readOnly": true}},
			"envFrom":         []object{{"secretRef": object{"name": target + "-settings"}}},
		}
		resources := []string{role + ".json", "ingress.json"}
		if !worker {
			env = append(env, object{"name": "HOST", "value": "0.0.0.0"}, object{"name": "PORT", "value": "3000"})
			container["ports"] = []object{{"containerPort": 3000, "name": "https"}}
			container["readinessProbe"] = object{"tcpSocket": object{"port": "https"}}
			resources = append(resources, "service.json")
			w.packages[base+"service.json"] = pretty(object{"apiVersion": "v1", "kind": "Service", "metadata": object{"name": name}, "spec": object{"selector": labels, "ports": []object{{"name": "https", "port": 3000, "targetPort": "https"}}}})
		}
		container["env"] = env
		pod["containers"] = []object{container}
		w.packages[base+role+".json"] = pretty(object{"apiVersion": "apps/v1", "kind": "Deployment", "metadata": object{"name": target},
			"spec": object{"replicas": 1, "selector": object{"matchLabels": labels}, "template": object{"metadata": object{"labels": labels}, "spec": pod}}})
		policy := object{"podSelector": object{"matchLabels": labels}, "policyTypes": []string{"Ingress"}}
		if !worker && s.spec.OpenAPI != "" {
			policy["ingress"] = []object{{"from": []object{{"podSelector": object{"matchLabels": object{"kimepop.io/gateway": "true"}}}}, "ports": []object{{"port": 3000, "protocol": "TCP"}}}}
		}
		w.packages[base+"ingress.json"] = pretty(object{"apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": object{"name": target}, "spec": policy})
		const k = "apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\n"
		w.packages[base+"kustomization.yaml"] = []byte(k + "resources: [" + strings.Join(resources, ", ") + "]\n")
		for _, stage := range []string{"development", "testing", "production", "recovery"} {
			replicas := 1
			if stage == "production" && !worker {
				replicas = 2
			}
			overlay := fmt.Sprintf(k+`namespace: kp-%s
resources: [../../../%s]
replicas:
- name: %s
  count: %d
patches:
- target: {kind: Deployment}
  patch: |-
    - op: add
      path: /spec/template/spec/containers/0/env/-
      value: {name: APP_ENV, value: %s}
`, stage, strings.TrimSuffix(strings.TrimPrefix(base, "deploy/"), "/"), target, replicas, stage)
			w.packages["deploy/environments/"+stage+"/"+target+"/kustomization.yaml"] = []byte(overlay)
		}
	}
	return nil
}
