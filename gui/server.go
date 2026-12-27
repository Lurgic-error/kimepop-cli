// Package gui hosts the offline project designer in the standalone Go CLI.
package gui

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/Lurgic-error/kimepop-cli"
	"github.com/Lurgic-error/kimepop-cli/internal/scaffold"
)

//go:embed web/*
var web embed.FS

type issuerDatabase string

func (d *issuerDatabase) UnmarshalJSON(data []byte) error {
	var value string
	if json.Unmarshal(data, &value) != nil || (value != "postgres" && value != "mysql" && value != "mongodb" && value != "sqlite") {
		return errors.New("invalid IAM database override")
	}
	*d = issuerDatabase(value)
	return nil
}

// Omission requests automatic naming. An explicitly blank or null override
// must not silently change a saved route.
type modulePlural string

func (p *modulePlural) UnmarshalJSON(data []byte) error {
	var value string
	if json.Unmarshal(data, &value) != nil || value == "" {
		return errors.New("expected a nonempty module plural")
	}
	*p = modulePlural(value)
	return nil
}

type moduleSingular string

func (s *moduleSingular) UnmarshalJSON(data []byte) error {
	var value string
	if json.Unmarshal(data, &value) != nil || !identifier.MatchString(value) {
		return errors.New("expected a module singular name")
	}
	*s = moduleSingular(value)
	return nil
}

func (p modulePlural) resolve(module string, singular moduleSingular) (entity, override, route string, valid bool) {
	if p != "" && !pluralName.MatchString(string(p)) {
		return "", "", "", false
	}
	return scaffold.NewModuleNames(path.Base(module), string(singular), string(p))
}

type design struct {
	Name, Runtime, Database, IAM string
	IAMRuntime                   issuerRuntime   `json:"iamRuntime,omitempty"`
	IAMDatabase                  issuerDatabase  `json:"iamDatabase,omitempty"`
	ServiceProfiles              serviceProfiles `json:"serviceProfiles,omitempty"`
	Architecture                 json.RawMessage `json:"architecture,omitempty"`
	Enterprise                   bool
	Modules                      []struct {
		Name, Domain, Fields, Statuses, Service string
		Singular                                moduleSingular `json:"singular,omitempty"`
		Plural                                  modulePlural   `json:"plural,omitempty"`
		Options, Behavior                       json.RawMessage
		Files                                   bool
	}
}

var (
	project            = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9-]{0,62}$`)
	generatedDirectory = regexp.MustCompile(`(?i)^(controllers|docs|entities|events|handlers|models|policies|repositories|routes|tests|validators)$`)
	moduleName         = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]{0,62}(/[A-Za-z][A-Za-z0-9]{0,62})*$`)
	pluralName         = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]{0,69}$`)
	identifier         = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]{0,62}$`)
	fields             = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_/:,()!\[\]]+$`)
	statuses           = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*(,[A-Za-z][A-Za-z0-9_]*){0,31}$`)
)

func (d design) valid() bool {
	if !project.MatchString(d.Name) || d.Modules == nil {
		return false
	}
	switch d.Runtime {
	case "go":
		if d.Database != "postgres" && d.Database != "sqlite" && (d.Enterprise || (d.Database != "sqlserver" && d.Database != "oracle" && d.Database != "mongodb" && d.Database != "mysql")) {
			return false
		}
	case "node":
		if (d.Database != "mongodb" && d.Database != "postgres" && d.Database != "mysql" && d.Database != "sqlite") || d.Enterprise {
			return false
		}
	default:
		return false
	}
	seen := map[string]bool{}
	owned := map[string]bool{}
	for _, m := range d.Modules {
		owner := m.Service
		if owner == "" {
			owner = d.Name
		}
		// Only a project record can disambiguate repeated local names.
		key := strings.ToLower(m.Name)
		if len(d.Architecture) != 0 && string(d.Architecture) != "null" {
			key = strings.ToLower(owner) + "/" + key
		}
		if len(m.Name) > 127 || !moduleName.MatchString(m.Name) || seen[key] || m.Domain != "" && !identifier.MatchString(m.Domain) ||
			len(m.Options) > 32768 || len(m.Behavior) > 32768 || len(m.Fields) > 8192 || len(m.Statuses) > 1024 || m.Statuses != "" && !statuses.MatchString(m.Statuses) {
			return false
		}
		if parent := path.Dir(m.Name); parent != "." && (!owned[owner+"/"+parent] || generatedDirectory.MatchString(path.Base(m.Name))) {
			return false
		}
		owned[owner+"/"+m.Name] = true
		seen[key] = true
		if m.Fields != "" && (!fields.MatchString(m.Fields) || strings.Count(m.Fields, ":") > 256) {
			return false
		}
	}
	_, err := d.services()
	return err == nil
}

func (d design) commands() [][]string {
	create := []string{"create-project", d.Name}
	if d.Runtime == "go" {
		create = []string{"new", d.Name, "--db", d.Database}
		if d.Enterprise {
			create = append(create, "--enterprise")
		}
	}
	if d.Runtime == "node" {
		create = append(create, "--db", d.Database)
	}
	commands := [][]string{create}
	for _, m := range d.Modules {
		args := []string{"add-module", m.Name}
		if parent := path.Dir(m.Name); parent != "." {
			args = []string{"add-sub-module", parent, path.Base(m.Name)}
		}
		if m.Singular != "" {
			args = append(args, "--singular", string(m.Singular))
		}
		if _, plural, _, _ := m.Plural.resolve(m.Name, m.Singular); plural != "" {
			args = append(args, "--plural", plural)
		}
		if m.Domain != "" {
			args = append(args, "--domain", m.Domain)
		}
		if m.Fields != "" {
			args = append(args, "--fields", m.Fields)
		}
		if m.Files {
			args = append(args, "--files")
		}
		if len(m.Options) > 0 {
			args = append(args, "--field-options", string(m.Options))
		}
		if len(m.Behavior) > 0 {
			args = append(args, "--module-options", string(m.Behavior))
		}
		if m.Statuses != "" {
			args = append(args, "--statuses", m.Statuses)
		}
		commands = append(commands, args)
	}
	if d.IAM == "embedded" {
		commands = append(commands, []string{"add-iam"})
	}
	return commands
}

// Only these operator-facing messages may cross the local HTTP boundary.
// Underlying filesystem and process errors can include private host paths.
type generationHint string

func (hint generationHint) Error() string { return string(hint) }

func generationMessage(err error) string {
	var hint generationHint
	if errors.As(err, &hint) {
		return string(hint)
	}
	return "Could not assemble the project. Check local storage permissions and the service configuration."
}

// Match the companion's source budget. Each entry costs metadata even when empty.
func chargeSource(used *int64, name string, size int64) error {
	if size < 0 || size > 16<<20 {
		return generationHint("Each source file must fit within 16 MiB.")
	}
	*used += size + int64(len(name)) + 1024
	if *used > 256<<20 {
		return generationHint("Source and file metadata exceed 256 MiB. Split the export.")
	}
	return nil
}

func handler(host string) http.Handler {
	var busy atomic.Bool
	var receipts generationReceipts
	var cache ownerCache
	assets, _ := fs.Sub(web, "web")
	files := http.FileServerFS(assets)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Kimepop-Host", "designer")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
		if r.Host != host {
			http.Error(w, "Local requests only.", http.StatusForbidden)
			return
		}
		if r.Method == "GET" {
			if r.URL.Path == "/service-examples.json" {
				// The offline designer can generate only Go services.
				examples := make(map[string]json.RawMessage)
				for _, id := range []string{"go-embedded", "go-standalone"} {
					source, err := kimepop.Assets.ReadFile("docs/designs/" + id + ".kimepop.json")
					if err != nil || !json.Valid(source) {
						http.Error(w, "Service examples unavailable.", http.StatusInternalServerError)
						return
					}
					examples[id] = source
				}
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(examples)
				return
			}
			// Only the bundled data validators are available to the offline designer.
			switch r.URL.Path {
			case "/templates/core/utils/workflow-policy.mjs":
				data, err := kimepop.Assets.ReadFile("templates/core/utils/workflow-policy.mjs")
				if err != nil {
					http.NotFound(w, r)
					return
				}
				w.Header().Set("Content-Type", "text/javascript")
				w.Write(data)
				return
			case "/templates/core/utils/fieldValues.js", "/templates/core/utils/inflection.js":
				data, err := kimepop.Assets.ReadFile(strings.TrimPrefix(r.URL.Path, "/"))
				if err != nil {
					http.NotFound(w, r)
					return
				}
				w.Header().Set("Content-Type", "text/javascript")
				fmt.Fprintf(w, "const module = {}, Buffer = {byteLength: value => new TextEncoder().encode(value).length};\n%s\nexport default module.exports;", data)
				return
			}
			files.ServeHTTP(w, r)
			return
		}
		if r.Method != "POST" || (r.URL.Path != "/generate" && r.URL.Path != "/generation/status" && r.URL.Path != "/index-preview" && r.URL.Path != "/cli-reference") {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Origin") != "http://"+host || r.Header.Get("Content-Type") != "application/json" {
			http.Error(w, "Use the local editor.", http.StatusForbidden)
			return
		}
		if r.URL.Path == "/cli-reference" {
			cliReference(w, r)
			return
		}
		if r.URL.Path == "/generation/status" {
			receipts.status(w, r)
			return
		}
		if r.URL.Path == "/index-preview" {
			if !busy.CompareAndSwap(false, true) {
				http.Error(w, "Another project task is in progress.", http.StatusConflict)
				return
			}
			defer busy.Store(false)
			previewIndex(w, r)
			return
		}
		id := r.Header.Get("X-Kimepop-Generation")
		if values := r.Header.Values("X-Kimepop-Generation"); len(values) > 1 || len(values) == 1 && !generationID.MatchString(id) {
			http.Error(w, "Invalid generation id.", http.StatusBadRequest)
			return
		}
		var d design
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<20))
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			http.Error(w, "Choose a design up to 16 MiB.", http.StatusRequestEntityTooLarge)
			return
		}
		if err != nil || json.Unmarshal(body, &d) != nil || !d.valid() {
			http.Error(w, "Invalid project design.", http.StatusBadRequest)
			return
		}
		if !busy.CompareAndSwap(false, true) {
			http.Error(w, "Another project is generating. Try again shortly.", http.StatusConflict)
			return
		}
		defer busy.Store(false)
		if _, found := receipts.get(id); found {
			http.Error(w, "This generation id is already in use.", http.StatusConflict)
			return
		}
		receipts.update(id, generationProgress{Stage: "generating"})
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Minute)
		defer cancel()
		data, err := generate(ctx, d, &cache, func(report generationProgress) { receipts.update(id, report) })
		if err != nil {
			value, _ := receipts.get(id)
			value.Stage, value.Service = "failed", ""
			if r.Context().Err() != nil {
				value.Stage = "cancelled"
			}
			receipts.update(id, value)
			http.Error(w, generationMessage(err), http.StatusUnprocessableEntity)
			return
		}
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", d.Name+".zip"))
		w.Write(data)
	})
}

func Run(args []string) error {
	flags := flag.NewFlagSet("gui", flag.ContinueOnError)
	designer := flags.Bool("designer", false, "use only the embedded Go designer")
	directory := flags.String("project", "", "edit one trusted project using the Node.js GUI host")
	port := flags.Int("port", 4317, "loopback port (0 picks an available port)")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if flags.NArg() != 0 || *port < 0 || *port > 65535 || (*designer && *directory != "") {
		return errors.New("usage: gui [--port NUMBER] [--project PATH | --designer]")
	}
	hostArgs := []string{"gui", "--port", fmt.Sprint(*port)}
	if *directory != "" {
		return RunCompanion(append(hostArgs, "--project", *directory))
	}
	if !*designer {
		if node, script := installedConsole(); node != "" {
			return runCompanion(node, script, hostArgs)
		}
	}
	if _, cert := os.LookupEnv("KIMEPOP_GUI_TLS_CERT_FILE"); cert {
		return errors.New("GUI TLS requires the matching Node.js console")
	}
	if _, key := os.LookupEnv("KIMEPOP_GUI_TLS_KEY_FILE"); key {
		return errors.New("GUI TLS requires the matching Node.js console")
	}
	listener, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		return err
	}
	host := listener.Addr().String()
	fmt.Printf("Kimepop project builder  http://%s\nPress Ctrl+C to stop.\n", host)
	fmt.Println("Embedded designer. Use kimepop-go gui --project PATH with the matching Node.js CLI to manage an existing project.")
	return (&http.Server{Handler: handler(host), ReadTimeout: 10 * time.Second, IdleTimeout: time.Minute}).Serve(listener)
}
