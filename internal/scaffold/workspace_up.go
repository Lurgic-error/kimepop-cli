package scaffold

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// One local database container, volume, network and password per owner.
func (w workspacePlan) compose() []byte {
	services, volumes, networks := object{}, object{}, object{}
	for _, s := range w.services {
		if s.spec.Runtime != "go" || s.spec.Database != "postgres" {
			continue
		}
		name := strings.ToLower(s.spec.Name)
		key := "db-" + name
		password := "${KIMEPOP_" + strings.ToUpper(strings.ReplaceAll(name, "-", "_")) + "_PASSWORD:?Set a separate local database password}"
		services[key] = object{"image": "postgres:17", "environment": object{"POSTGRES_DB": s.spec.DatabaseName, "POSTGRES_PASSWORD": password}, "ports": []string{"127.0.0.1::5432"}, "volumes": []string{key + ":/var/lib/postgresql/data"}, "networks": []string{key}}
		volumes[key] = object{}
		networks[key] = object{}
	}
	return pretty(object{"services": services, "volumes": volumes, "networks": networks})
}

type serviceLaunch struct {
	name, dir, binary string
	env               []string
}

func localServiceSettings(file string) (map[string]string, error) {
	errSettings := errors.New("expected a private JSON service settings file")
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 1<<20 {
		return nil, errSettings
	}
	data, err := os.ReadFile(file)
	var values map[string]string
	if err != nil || schema.CheckJSON(data) != nil || json.Unmarshal(data, &values) != nil || values["JWT_AUDIENCE"] == "" || values["DATABASE_URL"] == "" {
		return nil, errSettings
	}
	for key, value := range values {
		if !slices.Contains(strings.Fields("PORT DATABASE_URL JWT_AUDIENCE JWT_ISSUER JWT_PUBLIC_KEYS OIDC_DISCOVERY TENANT_ID SERVICE_PURPOSE SERVICE_SUBJECTS TLS_CA_FILE TLS_CERT_FILE TLS_KEY_FILE KIMEPOP_FIELD_KEYS KIMEPOP_WORKLOAD_ISSUERS KIMEPOP_SCIM_CLIENT KIMEPOP_VAULT_ADDR KIMEPOP_VAULT_KEY KIMEPOP_VAULT_TOKEN KIMEPOP_VAULT_CIPHERTEXT"), key) || strings.ContainsRune(value, 0) {
			return nil, errSettings
		}
	}
	return values, nil
}

func workspaceUp(dir string, o options, out io.Writer) error {
	specs, err := serviceInventory(dir)
	if err != nil {
		return err
	}
	names := slices.Sorted(maps.Keys(specs))
	if o.services != "" {
		names = strings.Split(o.services, ",")
	}
	var jobs []serviceLaunch
	var selected []object
	ports, dbs, audiences := map[int]bool{}, map[string]bool{}, map[string]bool{}
	if o.envDir == "" {
		return errors.New("set --env-dir to private per-service settings")
	}
	for _, name := range names {
		if specs[name].Runtime != "go" {
			if o.services != "" {
				return errors.New("unknown or external service")
			}
			continue
		}
		values, err := localServiceSettings(filepath.Join(o.envDir, name+".json"))
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		port, err := strconv.Atoi(values["PORT"])
		if err != nil || port < 1024 || port > 65535 || ports[port] || dbs[values["DATABASE_URL"]] || audiences[values["JWT_AUDIENCE"]] {
			return errors.New("require distinct service ports, database URLs and audiences")
		}
		ports[port] = true
		dbs[values["DATABASE_URL"]] = true
		audiences[values["JWT_AUDIENCE"]] = true
		env := []string{"HOST=127.0.0.1", "APP_ENV=development"}
		for _, k := range slices.Sorted(maps.Keys(values)) {
			env = append(env, k+"="+values[k])
		}
		jobs = append(jobs, serviceLaunch{name: name, dir: filepath.Join(dir, "services", name), env: env})
		if o.jsonOutput {
			selected = append(selected, object{"name": name, "port": port})
		} else {
			fmt.Fprintln(out, "local service", name, port)
		}
	}
	if len(jobs) == 0 {
		return errors.New("no Go services selected")
	}
	event := func(state string) error {
		if !o.jsonOutput {
			return nil
		}
		return json.NewEncoder(out).Encode(object{"state": state, "services": selected})
	}
	if o.dry {
		return event("review")
	}
	// Never mix untrusted process output with the launcher's event stream.
	logs := out
	if o.jsonOutput {
		logs = io.Discard
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	tmp, err := os.MkdirTemp("", "kimepop-up-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	for i := range jobs {
		job := &jobs[i]
		job.binary = filepath.Join(tmp, job.name+".exe")
		cmd := exec.CommandContext(ctx, "go", "build", "-o", job.binary, ".")
		cmd.Dir = job.dir
		cmd.Stderr = logs
		if err = cmd.Run(); err != nil {
			return err
		}
	}
	output := &serializedOutput{out: logs}
	exited := make(chan string, len(jobs))
	var children []*localProcess
	defer func() {
		for _, child := range children {
			child.stop()
		}
	}()
	for _, job := range jobs {
		if ctx.Err() != nil {
			return nil
		}
		child, err := launchLocal(job.binary, job.dir, job.env, output)
		if err != nil {
			return err
		}
		children = append(children, child)
		go func() { <-child.done; exited <- job.name }()
	}
	// This confirms process creation only. Readiness still belongs to the service.
	if err = event("launched"); err != nil {
		return err
	}
	select {
	case <-ctx.Done():
		return nil
	case name := <-exited:
		return fmt.Errorf("service %s exited", name)
	}
}
