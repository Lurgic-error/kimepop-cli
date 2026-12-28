package scaffold

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"context"
	"github.com/Lurgic-error/kimepop-cli/internal/addons/adapters"
	"github.com/Lurgic-error/kimepop-cli/internal/archive"
	"github.com/Lurgic-error/kimepop-cli/internal/contractgen"
	"github.com/Lurgic-error/kimepop-cli/internal/migration"
	"github.com/Lurgic-error/kimepop-cli/internal/release"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"time"
)

const version = "0.5.0-rc.7"
const metadataUsage = `  version                Print version and platform details as JSON
  -v | -V | --version    Print only the version
  completion bash|zsh|fish
  handbook TERM          Search bundled guides offline
  spec-schema            Print the module schema as JSON
  field-types            List field types and --fields examples`
const archiveUsage = `  archive put|verify FILE SHA256    Use a private file and the configured retention destination`
const keyUsage = `  api-key issue ID --permissions CSV --ttl DURATION --output NEW_DIR [--input REGISTRY] [--signed]
  api-key list --input REGISTRY
  api-key revoke ID --input REGISTRY --output NEW_DIR`

const usage = `kimepop-go — scaffold standalone Go APIs
  [--offline] COMMAND [ARGS]
  help | -h | --help
  gui [--port NUMBER] [--project PATH | --designer]    Start the local project builder
  oidc-profile --template | --install | --check    Manage one private profile via the matching Node CLI. Install from stdin only.
  indexes plan|status MODULE [--json]    Inspect managed document indexes
  indexes apply MODULE --approve DIGEST [--json]    Set KIMEPOP_MIGRATION_ACTOR and approve the current plan
  build-design DESIGN [-o ZIP]    Build a saved design. Use -o or --output for a new ZIP.
  source-history [--id SAVE_ID | --before SAVE_ID]    Inspect local GUI saves with the matching Node CLI
  recover-source SAVE_ID NEW_DIRECTORY    Recover an interrupted GUI save into a separate folder
  tenant-operation review    Review the private enterprise profile with the matching Node CLI
  tenant-operation apply     Review again and type the displayed ID to confirm
  tenant-operation status ID    Check an earlier attempt before retrying
  workspace-status [--json] [--contracts] [--implementations]    Compare owners, saved contracts and source links using the matching Node CLI
  new --interactive | m --interactive
  workflow show MODULE | check MODULE FROM TO | set MODULE GRAPH.json
  workflow show MODULE --managed | check MODULE FROM TO --managed
  workflow set MODULE PROPOSAL.json --managed --dry-run | --managed --approve DIGEST
  workflow design NEW.html | validate FILE | simulate FILE FACTS.json
  workflow import-bpmn FILE.bpmn | export-bpmn FILE.json
  init [NAME] [--db postgres|sqlite|mongodb|mysql|sqlserver|oracle] [--enterprise]
` + metadataUsage + `
  fixtures MODULE [--count N]
  create-project|new NAME [--db postgres|sqlite|mongodb|mysql|sqlserver|oracle] [--enterprise]
  add-module|m NAME [--fields 'name:string!,state:enum(A,B)']
  add-sub-module PARENT NAME [--fields SPEC]
  add-iam [--force]
  workspace import SOURCE NEW_SPEC_DIR [--dry-run]
  workspace MANIFEST.json DESTINATION [--dry-run [--json] | --approve SHA256]
  workspace sync MANIFEST.json DESTINATION [--dry-run [--json] | --approve SHA256]
    [--rename OLD=NEW | --move SOURCE/MODULE=DESTINATION]
  workspace up DESTINATION --env-dir DIR [--services NAME,NAME] [--dry-run] [--json]
  workspace build|verify DESTINATION [--dry-run]
  import-node NODE_PROJECT
  generate|g [MODULE]
  validate [--json] | spec-migrate [--dry-run] | lint [--strict] | fmt [--dry-run]
  test | verify | benchmark | build | package | docs | serve | dev | seed | backup
  inspect | graph [--dot] | routes | plan | diff
  doctor [--strict] [--no-exit-code]
  upgrade [--allow-dirty] | upgrade --report
  permissions explain --actor ROLE --action ACTION --module MODULE [--claims JSON] [--record JSON] [--grants CSV]
  permissions matrix
  privacy discover|register MODULE --input FILE
  privacy release MODULE --input FILE --subject FIELD --group FIELD[,FIELD...] [--minimum N]
  privacy anonymize MODULE --input FILE --subject FIELD --group FIELD [--minimum N]
  privacy inventory | fixtures MODULE [--count N] | pseudonymize MODULE --input FILE
` + archiveUsage + `
` + keyUsage + `
  release build VERSION NEW_DIR | release verify|preflight DIR
  release smoke|post-deploy|post-rollback DIR ORIGIN
  deploy|rollback ARTIFACT APPROVAL.json [--dry-run]
  restore NEW_FILE_OR_DATABASE TRUSTED_SHA256 [--dry-run]
  MySQL and MongoDB copies require the matching Node CLI and native tools.
  spec-diff MODULE BASELINE
  add BUNDLE.json | remove NAME
  extension search DIRECTORY [TERM]
  extension test | extension docs | extension run NAME COMMAND
  extension bind PACK MODULE | extension upgrade BUNDLE.json | extension disable NAME | extension enable NAME
  sdk | testkit
  extension install payments|ledger|geo|cases|licensing|inspections|syncing|locale|exchange|assist|adapters
  contract generate FILE NEW_DIR | contract merge LEFT RIGHT | contract diff OLD NEW
  api-diff BASELINE.json
  migrate-fields MODULE [--values FILE|- | --csv-template | --csv FILE|- | --recalculate] [--json] [--approve DIGEST]
  backfill-numbers MODULE.FIELD [--json] [--approve DIGEST]
  migrate diff [--json]    Compare the source with the latest revision without a database connection
  migrate check|create NAME|plan|inspect|receipts|prune-receipts|maintain|repair MODULE[.FIELD]|backup|tenant-provision|tenant-export|tenant-import|backfill MODULE.FIELD|apply|status|verify|rollback-plan|rollback-check|rollback
  migrate inspect --preview    Inspect database size, lookup plans and eligible maintenance tasks
  migrate maintain|repair MODULE[.FIELD]|backfill MODULE.FIELD --preview | --approve DIGEST
  migrate prune-receipts --preview | --approve DIGEST    Review expired receipts before cleanup. Without flags Go prunes immediately.
  migrate tenant-export|tenant-import|tenant-provision --preview | --approve DIGEST    Review an enterprise operation. Without flags Go applies immediately.

Project and module options
  new, create-project and init accept --db or --database (default postgres).
  -f/--fields, --field-options JSON, --module-options JSON, -d/--domain, -s/--statuses,
  --singular, --plural, --files, --export FIELD[,FIELD...], --publication, --unarchive
  Use --junction LEFT,RIGHT only with add-module or m.
  On add-module, add-sub-module and generate, --force replaces authored hooks.
  Check COMMAND --help before using --dry-run. Commands such as archive and api-key have no preview.

Node.js companion
  gui prefers a compatible installation. Use --designer for the embedded designer.
  gui --project, build-design and indexes launch the operator's CLI without a version check.
  Use a trusted kimepop on PATH or set KIMEPOP_NODE_CLI to the absolute path of bin/cli.js.

Use --offline before a command below to disable Go dependency and toolchain downloads.
Authored programs may still use the network.

Offline command names
  ` + offlineCommands

type options struct {
	documentCopy                                                         DocumentCopyRunner
	ambiguousCopy                                                        bool
	csv                                                                  string
	csvTemplate, recalculate                                             bool
	move, rename                                                         string
	services, envDir                                                     string
	report                                                               bool
	explicit                                                             map[string]bool
	approve                                                              string
	receiptPreview                                                       bool
	dot                                                                  bool
	jsonOutput                                                           bool
	subject, group                                                       string
	minimum                                                              int
	count                                                                int
	input                                                                string
	inspection                                                           permissionOptions
	junction                                                             string
	files, publication, unarchive                                        bool
	exportFields                                                         string
	enterprise                                                           bool
	dry, force, strict, noExit, allowDirty, managedWorkflow              bool
	db, fields, fieldOptions, moduleOptions, domain, statuses, one, many string
}
type config struct {
	Architecture string              `json:"architecture,omitempty"`
	Conventions  *projectConventions `json:"conventions,omitempty"`
	Enterprise   bool                `json:"enterprise,omitempty"`
	IAM          bool                `json:"iam,omitempty"`
	Actor        actorDeclarations   `json:"actor,omitempty"`
	Name         string              `json:"name"`
	Database     string              `json:"database"`
	ActorFields  []string            `json:"actorFields,omitempty"`
}
type project struct {
	consumerPermissions []string
	extensions          extensions
	pending             map[string]bool
	iam                 bool
	seed                []byte
	config
	root    string
	specs   map[string]schema.Spec
	modules map[string]schema.Module
}

func tenantReviewCommand(pos []string) bool {
	return len(pos) == 1 && slices.Contains([]string{"tenant-export", "tenant-import", "tenant-provision"}, pos[0])
}

func Run(args []string, out io.Writer) error {
	return RunWithDocumentCopy(args, out, nil)
}

// RunWithDocumentCopy enables the installed operator companion only at the
// CLI composition root. Embedded generator callers do not launch other tools.
func RunWithDocumentCopy(args []string, out io.Writer, copies DocumentCopyRunner) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprintln(out, usage)
		return nil
	}
	cmd := args[0]
	if len(args) == 2 && (args[1] == "--help" || args[1] == "-h") {
		switch cmd {
		case "version", "spec-schema", "completion", "field-types", "handbook":
			fmt.Fprintln(out, metadataUsage)
			return nil
		case "archive":
			fmt.Fprintln(out, archiveUsage)
			return nil
		case "api-key":
			fmt.Fprintln(out, keyUsage)
			return nil
		}
	}
	switch cmd {
	case "version", "spec-schema", "completion", "field-types", "handbook":
		return metadata(args, out)
	case "backup":
		return RunWithDocumentCopy(append([]string{"migrate", "backup"}, args[1:]...), out, copies)
	case "fixtures":
		return Run(append([]string{"privacy", "fixtures"}, args[1:]...), out)
	case "permissions":
		if len(args) == 1 {
			return Run([]string{"permissions", "matrix"}, out)
		}
	case "archive":
		return archive.Run(context.Background(), args[1:], out, nil)
	case "api-key":
		return manageKeys(args[1:], out)
	case "-v", "--version", "-V":
		fmt.Fprintln(out, version)
		return nil
	case "lint":
		cmd = "doctor"
	case "new":
		cmd = "create-project"
	case "m":
		cmd = "add-module"
	case "g":
		cmd = "generate"
	}
	if (cmd == "create-project" || cmd == "add-module") && len(args) == 2 && args[1] == "--interactive" {
		return interactive(cmd, os.Stdin, out)
	}
	var o options
	flags := flag.NewFlagSet(cmd, flag.ContinueOnError)
	flags.SetOutput(out)
	flags.Usage = func() { fmt.Fprintln(out, usage); flags.PrintDefaults() }
	minArgs, maxArgs := 0, 0
	if cmd != "doctor" {
		flags.BoolVar(&o.dry, "dry-run", false, "plan without writing")
	}
	switch cmd {
	case "add", "remove":
		minArgs, maxArgs = 1, 1
	case "release":
		minArgs, maxArgs = 2, 3
	case "contract":
		minArgs, maxArgs = 3, 3
	case "workflow":
		minArgs, maxArgs = 2, 4
		flags.BoolVar(&o.managedWorkflow, "managed", false, "inspect or edit the workflow policy and action-owned transitions")
		flags.StringVar(&o.approve, "approve", "", "apply this exact managed workflow review")
	case "extension":
		minArgs, maxArgs = 1, 3
	case "validate":
		flags.BoolVar(&o.jsonOutput, "json", false, "machine-readable diagnostics")
	case "graph":
		flags.BoolVar(&o.dot, "dot", false, "render Graphviz diagram")
	case "testkit", "sdk", "test", "verify", "benchmark", "serve", "dev", "build", "package", "docs", "seed", "spec-migrate", "inspect", "routes", "fmt", "diff", "plan":
	case "privacy":
		minArgs, maxArgs = 1, 2
		flags.StringVar(&o.subject, "subject", "", "unique subject identifier field")
		flags.StringVar(&o.group, "group", "", "approved boolean or enum category")
		flags.IntVar(&o.minimum, "minimum", 5, "minimum distinct subjects per category")
		flags.IntVar(&o.count, "count", 1, "number of synthetic samples")
		flags.StringVar(&o.input, "input", "", "authorized local JSON array")
	case "permissions":
		minArgs, maxArgs = 1, 1
		o.inspection.flags(flags)
	case "backfill-numbers", "migrate-fields":
		if cmd == "migrate-fields" {
			flags.BoolVar(&o.recalculate, "recalculate", false, "review only stored formula results and versions")
			flags.BoolVar(&o.csvTemplate, "csv-template", false, "export eligible IDs and blank correction cells to stdout")
			flags.StringVar(&o.csv, "csv", "", "completed versioned CSV template or - for standard input")
			flags.StringVar(&o.input, "values", "", "corrections file or - for standard input")
		}
		minArgs, maxArgs = 1, 1
		flags.StringVar(&o.approve, "approve", "", "apply this exact preview with KIMEPOP_MIGRATION_ACTOR")
		flags.BoolVar(&o.jsonOutput, "json", false, "machine-readable preview")
	case "migrate":
		minArgs, maxArgs = 1, 2
		flags.BoolVar(&o.jsonOutput, "json", false, "structured, source-only migrate diff")
		flags.BoolVar(&o.receiptPreview, "preview", false, "read counts and a review code for this operation")
		flags.StringVar(&o.approve, "approve", "", "run only the operation matching this review code")
	case "add-iam":
		flags.BoolVar(&o.force, "force", false, "replace IAM preset files")
	case "workspace":
		minArgs, maxArgs = 2, 3
		flags.BoolVar(&o.jsonOutput, "json", false, "structured workspace preview or service-launch events")
		flags.StringVar(&o.rename, "rename", "", "OLD=NEW matching a service rename")
		flags.StringVar(&o.move, "move", "", "SOURCE/MODULE=DESTINATION matching a transfer")
		flags.StringVar(&o.services, "services", "", "selected service names")
		flags.StringVar(&o.envDir, "env-dir", "", "directory of private service settings")
		flags.StringVar(&o.approve, "approve", "", "reviewed workspace change digest")
	case "restore", "spec-diff", "deploy", "rollback":
		minArgs, maxArgs = 2, 2
	case "api-diff", "import-node":
		minArgs, maxArgs = 1, 1
	case "create-project", "init":
		minArgs, maxArgs = 1, 1
		if cmd == "init" {
			minArgs = 0
		}
		flags.BoolVar(&o.force, "force", false, "refresh an existing project without resetting its configuration or hooks")
		flags.BoolVar(&o.enterprise, "enterprise", false, "require explicit record policies and scoped JWTs")
		flags.StringVar(&o.db, "db", "postgres", "postgres or sqlite, plus mongodb, mysql, sqlserver or oracle for standard document services")
		flags.StringVar(&o.db, "database", "postgres", "alias for --db")
	case "add-module", "add-sub-module":
		if cmd == "add-module" {
			flags.StringVar(&o.junction, "junction", "", "generate a unique pair of checked module links")
		}
		minArgs, maxArgs = 1, 1
		if cmd == "add-sub-module" {
			minArgs, maxArgs = 2, 2
		}
		flags.StringVar(&o.moduleOptions, "module-options", "", "workflow, endpoints, permissions, indexes and formulas")
		flags.StringVar(&o.fieldOptions, "field-options", "", "validation and storage settings by field path")
		for _, k := range []string{"fields", "f"} {
			flags.StringVar(&o.fields, k, "", "field declarations")
		}
		for _, k := range []string{"domain", "d"} {
			flags.StringVar(&o.domain, k, "", "event domain")
		}
		for _, k := range []string{"statuses", "s"} {
			flags.StringVar(&o.statuses, k, "", "comma-separated statuses")
		}
		flags.BoolVar(&o.files, "files", false, "attach files to records")
		flags.BoolVar(&o.publication, "publication", false, "publish drafts and unpublish to draft")
		flags.BoolVar(&o.unarchive, "unarchive", false, "add an alias for restore")
		flags.StringVar(&o.exportFields, "export", "", "CSV export columns (comma-separated)")
		flags.StringVar(&o.one, "singular", "", "singular override")
		flags.StringVar(&o.many, "plural", "", "plural override")
		fallthrough
	case "generate":
		if cmd == "generate" {
			maxArgs = 1
		}
		flags.BoolVar(&o.force, "force", false, "replace authored hooks")
	case "doctor":
		flags.BoolVar(&o.strict, "strict", false, "fail on TODO comments")
		flags.BoolVar(&o.noExit, "no-exit-code", false, "report problems and exit successfully")
	case "upgrade":
		flags.BoolVar(&o.report, "report", false, "report potential compatibility changes without writing")
		flags.BoolVar(&o.allowDirty, "allow-dirty", false, "allow upgrade outside a clean Git worktree")
	default:
		return fmt.Errorf("unknown command %q (see --help)", cmd)
	}
	var pos []string
	for rest := args[1:]; len(rest) > 0; {
		if err := flags.Parse(rest); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				return nil
			}
			return err
		}
		rest = flags.Args()
		if len(rest) > 0 {
			pos = append(pos, rest[0])
			rest = rest[1:]
		}
	}
	o.explicit = map[string]bool{}
	flags.Visit(func(f *flag.Flag) { o.explicit[f.Name] = true })
	o.documentCopy = copies
	o.ambiguousCopy = o.explicit["dry-run"] && (!o.dry || len(args) != len(pos)+2)
	if len(pos) < minArgs || len(pos) > maxArgs {
		return fmt.Errorf("invalid arguments for %s (see --help)", cmd)
	}
	if cmd == "workflow" && (o.explicit["managed"] || o.explicit["approve"]) {
		if err := workflowOptions(args, pos, o); err != nil {
			return err
		}
	}
	if cmd == "permissions" && pos[0] == "explain" && o.inspection.repeated {
		return fmt.Errorf("supply each option only once")
	}
	if cmd == "migrate" && tenantReviewCommand(pos) && (o.explicit["preview"] || o.explicit["approve"]) {
		valid := len(args) == 3 && args[2] == "--preview" || len(args) == 4 && args[2] == "--approve" && args[3] == o.approve
		if !valid || args[1] != pos[0] {
			return fmt.Errorf("use migrate %s --preview or --approve DIGEST", pos[0])
		}
	}
	if cmd == "extension" && pos[0] == "search" {
		return searchExtensions(pos[1:], out)
	}
	if cmd == "contract" {
		return contractgen.Run(pos, o.dry, out)
	}
	if cmd == "workspace" {
		if err := workspaceReviewFlags(args[1:], pos, o); err != nil {
			return err
		}
		if (o.rename != "" || o.move != "") && (len(pos) != 3 || pos[0] != "sync") {
			return errors.New("expected workspace sync")
		}
		if len(pos) == 2 && pos[0] == "up" && o.approve == "" && o.envDir != "" {
			return workspaceUp(pos[1], o, out)
		}
		if o.envDir != "" || o.services != "" {
			return errors.New("expected workspace up DESTINATION --env-dir DIR")
		}
		if len(pos) == 3 && pos[0] == "import" {
			if o.jsonOutput || o.approve != "" || o.ambiguousCopy {
				return errors.New("use workspace import SOURCE NEW_SPEC_DIR with optional --dry-run")
			}
			return importRegisters(pos[1], pos[2], o.dry, out)
		}
		if len(pos) == 3 && pos[0] == "sync" {
			return syncWorkspace(pos[1], pos[2], o, out)
		}
		if len(pos) != 2 {
			return fmt.Errorf("invalid workspace arguments")
		}
		if pos[0] == "build" || pos[0] == "verify" {
			if info, err := os.Stat(pos[0]); os.IsNotExist(err) || err == nil && info.IsDir() {
				if o.approve != "" || o.jsonOutput {
					return errors.New("use workspace build or verify with the destination and optional --dry-run")
				}
				return workspaceTool(pos[0], pos[1], o.dry, out)
			}
		}
		return generateWorkspace(pos[0], pos[1], o, out)
	}
	err := execute(cmd, pos, o, out)
	if cmd == "validate" && err != nil && o.jsonOutput {
		if encErr := json.NewEncoder(out).Encode(object{"valid": false, "error": err.Error()}); encErr != nil {
			return encErr
		}
	}
	if err != nil && cmd == "upgrade" {
		if o.dry {
			return fmt.Errorf("upgrade preview failed without writing changes: %w", err)
		}
		if o.allowDirty {
			return fmt.Errorf("upgrade failed: %w. Review the diff and restore affected files from a backup. A blanket checkout would discard prior uncommitted changes", err)
		}
		return fmt.Errorf("upgrade failed: %w. Review the diff before restoring affected files", err)
	}
	if err != nil && o.noExit {
		fmt.Fprintln(out, "FAIL", err)
		return nil
	}
	return err
}

func execute(cmd string, pos []string, o options, out io.Writer) error {
	cwd, err := os.Getwd()
	if err != nil {
		return err
	}
	p := project{pending: map[string]bool{}, root: cwd, specs: map[string]schema.Spec{}, modules: map[string]schema.Module{}}
	selected := strings.Join(pos, "/")
	if cmd == "init" {
		return initialize(cwd, selected, o, out)
	}
	if cmd == "create-project" {
		if !pathRE.MatchString(selected) {
			return fmt.Errorf("invalid project name %q", selected)
		}
		p.root = filepath.Join(cwd, selected)
		if info, err := os.Lstat(p.root); err == nil && info.IsDir() && o.force {
			if cfg, err := os.Lstat(filepath.Join(p.root, "kimepop.json")); err != nil || !cfg.Mode().IsRegular() {
				return fmt.Errorf("refusing to refresh a directory without kimepop.json")
			}
			if err := p.load(); err != nil {
				return err
			}
			if p.Name != selected {
				return fmt.Errorf("project name does not match destination")
			}
			if err := p.resolve(); err != nil {
				return err
			}
			files, err := p.render("upgrade", "", false, false)
			if err != nil {
				return err
			}
			return files.apply(p.root, "upgrade", o, out)
		} else if !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("destination already exists or is inaccessible: %s", selected)
		}
		if o.db == "postgresql" {
			o.db = "postgres"
		}
		p.config = config{Name: selected, Database: o.db, Enterprise: o.enterprise}
		selected = ""
	} else {
		if err := p.loadForCommand(cmd == "add-iam", o.force); err != nil {
			return err
		}
	}
	if !validDatabase(p.Database, p.Enterprise) {
		return errors.New("choose postgres or sqlite, or mongodb, mysql, sqlserver or oracle for standard document services")
	}
	if o.report {
		if o.allowDirty {
			return errors.New("report cannot apply changes")
		}
		return p.upgradeReport(out)
	}
	switch cmd {
	case "release":
		rel := release.Project{Root: p.root, Name: p.Name, Generator: version}
		if len(pos) == 3 && pos[0] == "build" {
			if err := execute("doctor", nil, options{}, io.Discard); err != nil {
				return err
			}
			return rel.Build(pos[1], pos[2], o.dry, out)
		}
		if len(pos) == 2 && pos[0] == "verify" {
			m, err := rel.Verify(pos[1])
			if err != nil {
				return err
			}
			return json.NewEncoder(out).Encode(m)
		}
		if len(pos) == 2 && pos[0] == "preflight" || len(pos) == 3 && slices.Contains([]string{"smoke", "post-deploy", "post-rollback"}, pos[0]) {
			m, err := rel.Verify(pos[1])
			if err != nil {
				return err
			}
			if o.dry {
				fmt.Fprintln(out, "would check", pos[0], m.Commit)
				return nil
			}
			if pos[0] == "preflight" {
				if driver := os.Getenv("DB_DRIVER"); driver != "" && driver != p.Database {
					return errors.New("configured database driver differs from release")
				}
				if p.Enterprise && (os.Getenv("AUTH_MODE") == "dev" || os.Getenv("JWT_ISSUER") == "" || os.Getenv("JWT_AUDIENCE") == "" || os.Getenv("TENANT_ID") == "") {
					return errors.New("missing enterprise release scope")
				}
				if err = execute("migrate", []string{"verify"}, options{}, io.Discard); err != nil {
					return err
				}
			} else if err = m.Probe(context.Background(), pos[2], p.Enterprise); err != nil {
				return err
			}
			return json.NewEncoder(out).Encode(object{"check": pos[0], "commit": m.Commit, "artifact": m.Binary, "passed": true, "at": time.Now().UTC()})
		}
		return errors.New("invalid release command")
	case "testkit":
		return p.testKit(o, out)
	case "sdk":
		return p.generateSDK(o, out)
	case "deploy", "rollback":
		return p.release(cmd, pos[0], pos[1], o.dry, out)
	case "workflow":
		if o.managedWorkflow {
			return p.reviewWorkflow(pos, o.approve, o.dry, out)
		}
		return p.workflow(pos, o.dry, out)
	case "add", "remove", "extension":
		return p.extensionCommand(cmd, pos, o.dry, out)
	case "test", "verify", "benchmark", "serve", "dev", "build", "package", "docs", "seed":
		return p.local(cmd, o, out)
	case "validate", "spec-migrate", "inspect", "graph", "routes", "fmt", "diff", "plan":
		return p.inspectProject(cmd, o, out)
	}
	if cmd == "privacy" {
		if err := p.resolve(); err != nil {
			return err
		}
		return p.privacy(pos, o, out)
	}
	if cmd == "permissions" {
		if err := p.resolve(); err != nil {
			return err
		}
		return p.inspectPermissions(pos[0], o.inspection, out)
	}
	if cmd == "spec-diff" {
		if err := p.resolve(); err != nil {
			return err
		}
		return p.specDiff(pos[0], pos[1], out)
	}
	if cmd == "api-diff" {
		if err := p.resolve(); err != nil {
			return err
		}
		return p.apiDiff(pos[0], out)
	}
	if cmd == "migrate" || cmd == "restore" || cmd == "backfill-numbers" || cmd == "migrate-fields" {
		if err := p.resolve(); err != nil {
			return err
		}
		managedCopy := (p.Database == "mysql" || p.Database == "mongodb") &&
			(cmd == "restore" || cmd == "migrate" && len(pos) > 0 && pos[0] == "backup")
		limit := 2 * time.Minute
		if managedCopy {
			// Leave time for the companion's five-minute tool limit, post-copy
			// verification and removal of private temporary files.
			limit = 7 * time.Minute
		}
		ctx, cancel := context.WithTimeout(context.Background(), limit)
		defer cancel()
		project := migration.FromModules(p.root, p.Name, p.Database, p.Enterprise, p.modules)
		if cmd == "migrate" && (o.explicit["preview"] || o.explicit["approve"]) {
			switch pos[0] {
			case "inspect", "maintain", "repair", "backfill":
				if o.dry || o.explicit["json"] || o.explicit["preview"] != o.receiptPreview || o.explicit["approve"] && (o.receiptPreview || len(o.approve) != 64) {
					return errors.New("use --preview or --approve with the exact database maintenance code")
				}
				return project.ReviewMaintenance(ctx, pos, o.approve, out)
			}
			if tenantReviewCommand(pos) {
				if o.dry || o.explicit["json"] || o.explicit["preview"] != o.receiptPreview ||
					o.explicit["approve"] && (o.receiptPreview || len(o.approve) != 64) {
					return errors.New("use --preview or --approve with the exact tenant review code")
				}
				return project.ReviewTenant(ctx, pos[0], o.approve, out)
			}
			if len(pos) != 1 || pos[0] != "prune-receipts" || o.explicit["json"] ||
				o.explicit["preview"] != o.receiptPreview ||
				o.explicit["approve"] && (o.dry || o.receiptPreview || len(o.approve) != 64) {
				return errors.New("use migrate prune-receipts --preview, then --approve with the exact review code")
			}
			return project.ReviewReceipts(ctx, o.approve, out)
		}
		// Validate the output mode before any driver can create a revision
		// or touch the database. All drivers share the source-only diff.
		if cmd == "migrate" && o.explicit["json"] {
			if !o.jsonOutput || len(pos) != 1 || pos[0] != "diff" {
				return errors.New("use --json only with migrate diff")
			}
			return project.DiffJSON(ctx, out)
		}
		if cmd == "backfill-numbers" || cmd == "migrate-fields" {
			if o.explicit["approve"] && (o.dry || len(o.approve) != 64) {
				return errors.New("use the exact preview digest")
			}
			if cmd == "migrate-fields" {
				if o.explicit["recalculate"] && (!o.recalculate || o.explicit["values"] || o.explicit["csv"] || o.explicit["csv-template"]) {
					return errors.New("recalculate formulas separately from corrections")
				}
				if o.csvTemplate && (o.explicit["approve"] || o.explicit["values"] || o.explicit["csv"]) || o.explicit["csv"] && (o.csv == "" || o.explicit["values"]) {
					return errors.New("choose one CSV template, CSV input or JSON corrections. Only a preview may be approved")
				}
				if o.csv != "" {
					o.input = o.csv
				}
				values := []byte("[]")
				if o.input != "" {
					file := os.Stdin
					var err error
					if o.input != "-" {
						file, err = os.Open(o.input)
						if err != nil {
							return errors.New("cannot open corrections file")
						}
						defer file.Close()
					}
					values, err = io.ReadAll(io.LimitReader(file, (1<<20)+1))
					if err != nil {
						return errors.New("cannot read corrections")
					}
				}
				var plan migration.FieldPlan
				var err error
				if o.recalculate {
					if err = p.reviewFormulaSource(pos[0]); err != nil {
						return err
					}
					plan, err = project.RecalculateFields(ctx, pos[0], o.approve)
				} else if o.csvTemplate || o.csv != "" {
					plan, err = project.MigrateCSVFields(ctx, pos[0], values, o.csvTemplate, o.approve)
				} else {
					plan, err = project.MigrateFields(ctx, pos[0], values, o.approve)
				}
				if err != nil {
					return err
				}
				if o.jsonOutput {
					return json.NewEncoder(out).Encode(plan)
				}
				if o.csvTemplate {
					_, err = io.WriteString(out, plan.Template)
					return err
				}
				return plan.Print(out)
			}
			plan, err := project.BackfillNumbers(ctx, pos[0], o.approve)
			if err != nil {
				return err
			}
			if o.jsonOutput {
				return json.NewEncoder(out).Encode(plan)
			}
			return plan.Print(out, o.approve != "")
		}
		if documentDriver(p.Database) != "" {
			if managedCopy {
				return documentCopy(ctx, project, cmd, pos, o, out)
			}
			return p.documentMigration(ctx, project, cmd, pos, o.dry, out)
		}
		if cmd == "restore" {
			if p.Database == "postgres" {
				return project.RestorePostgres(ctx, pos[0], pos[1], o.dry, out)
			}
			return project.RestoreSQLite(ctx, pos[0], pos[1], o.dry, out)
		}
		return project.Run(ctx, pos, o.dry, out)
	}
	if cmd == "add-iam" {
		if err := p.installIAM(o.force); err != nil {
			return err
		}
	}
	if cmd == "import-node" {
		if err := p.importNode(selected, out); err != nil {
			return err
		}
		selected = ""
	}
	if !pathRE.MatchString(p.Name) {
		return fmt.Errorf("invalid project name")
	}
	if err := p.config.validateActor(); err != nil {
		return err
	}
	if cmd == "upgrade" && !o.dry && !o.allowDirty {
		// A project ignored by an enclosing repository also reports a clean
		// status. Require a tracked project anchor before trusting that result.
		if err := exec.Command("git", "-C", p.root, "ls-files", "--error-unmatch", "--", "kimepop.json").Run(); err != nil {
			return fmt.Errorf("project is outside Git or kimepop.json is untracked. Back up the project before using --allow-dirty")
		}
		status, err := exec.Command("git", "-C", p.root, "status", "--porcelain", "--untracked-files=all", "--", ".").Output()
		if err != nil {
			return fmt.Errorf("cannot verify Git status. If outside a Git repository, back up the project and use --allow-dirty")
		}
		if len(status) > 0 {
			return fmt.Errorf("upgrade needs a clean Git tree or --allow-dirty")
		}
	}
	newSpec := false
	if cmd == "add-module" || cmd == "add-sub-module" {
		if !nameRE.MatchString(pos[len(pos)-1]) {
			return fmt.Errorf("use letters and digits for module names, starting with a letter")
		}
		if _, exists := p.specs[selected]; exists {
			if o.explicit["field-options"] || o.explicit["module-options"] {
				return errors.New("edit the existing spec and run generate")
			}
			if !o.force {
				return fmt.Errorf("module %s exists, edit its spec and run generate", selected)
			}
		} else {
			if err := p.defineModule(cmd, pos, o); err != nil {
				return err
			}
			newSpec = true
		}
	} else if cmd == "generate" && len(pos) > 0 {
		if _, ok := p.specs[selected]; !ok {
			return fmt.Errorf("unknown module %q", selected)
		}
	}
	if err := p.resolve(); err != nil {
		return err
	}
	var diagnostic error
	if cmd == "doctor" {
		for _, key := range slices.Sorted(maps.Keys(p.modules)) {
			fmt.Fprintln(out, "Module:", key)
		}
		p.referenceWarnings(out)
		if p.iam {
			registry := p.registry()
			if len(registry) == 0 {
				fmt.Fprintln(out, "no permissions defined yet")
			} else {
				fmt.Fprintln(out, len(registry), "permissions defined")
			}
			diagnostic = p.checkSeed(registry)
		}
	}
	plan, err := p.render(cmd, selected, newSpec, o.force)
	if err != nil {
		return err
	}
	if err = errors.Join(diagnostic, plan.apply(p.root, cmd, o, out)); err != nil {
		return err
	}
	if cmd == "doctor" {
		fmt.Fprintln(out, "PASS project matches specs")
	}
	if cmd == "upgrade" && p.iam {
		for _, key := range slices.Sorted(maps.Keys(p.modules)) {
			m := p.modules[key]
			if slices.Contains(m.Actions, "update") && slices.Contains(m.Actions, "changeStatus") {
				p.reviewStatusGrants(out, m.Spec, m.Entity, false)
			}
		}
	}
	if cmd == "create-project" {
		fmt.Fprintf(out, "Project %s (%s)\n", p.Name, p.Database)
	}
	return nil
}

// defineModule is shared by the CLI and the fresh-service batch builder.
// The caller controls when to resolve and write the full project.
func (p *project) defineModule(cmd string, pos []string, o options) error {
	selected := strings.Join(pos, "/")
	if c := p.Conventions; c != nil {
		if !o.explicit["domain"] && !o.explicit["d"] {
			o.domain = c.Domain
		}
		if !o.explicit["statuses"] && !o.explicit["s"] && !o.publication {
			o.statuses = strings.Join(c.Statuses, ",")
		}
		if !o.explicit["files"] {
			o.files = c.Files
		}
	}
	fields, display, err := parseFields(o.fields)
	if err != nil {
		return err
	}
	if o.explicit["field-options"] {
		if err := applyFieldOptions(fields, o.fieldOptions); err != nil {
			return err
		}
	}
	if cmd == "add-sub-module" {
		parent, ok := p.specs[pos[0]]
		if !ok {
			return fmt.Errorf("missing parent %s", pos[0])
		}
		name, _, _ := names(parent.Name, parent.Singular, parent.Plural)
		if _, ok := fields[name]; ok {
			return fmt.Errorf("field %s is reserved for the parent", name)
		}
		fields[name] = schema.Field{Type: "ref", To: pos[0], Required: true, Index: true, Parent: true}
		if o.domain == "" {
			o.domain = parent.Domain
			if o.domain == "" {
				o.domain = parent.Name
			}
		}
	}
	s := schema.Spec{Name: path.Base(selected), Fields: fields, Display: display, Domain: o.domain, Singular: o.one, Plural: o.many, Statuses: split(o.statuses)}
	if !o.explicit["singular"] && !o.explicit["plural"] {
		s.Plural, _, _ = NewModuleCollection(s.Name, "")
	}
	if o.junction != "" {
		if err := p.junction(&s, o.junction); err != nil {
			return err
		}
	}
	s.Files, s.ExportFields, s.Unarchive = o.files, split(o.exportFields), o.unarchive
	if o.publication {
		if err := enablePublication(&s); err != nil {
			return err
		}
	}
	if len(s.Statuses) > 0 {
		s.InitialStatus = s.Statuses[0]
	}
	if o.explicit["module-options"] {
		if o.publication {
			return errors.New("choose publication or module options")
		}
		if err := applyModuleOptions(&s, o.moduleOptions); err != nil {
			return err
		}
	}
	if err := checkJunctionOptions(s); err != nil {
		return err
	}
	p.specs[selected] = s
	return nil
}

func loadJSON(file string, dst any) error {
	raw, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return fmt.Errorf("%s: expected a JSON value other than null", file)
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err = dec.Decode(dst); err != nil {
		return fmt.Errorf("%s: %w", file, err)
	}
	if dec.Decode(new(any)) != io.EOF {
		return fmt.Errorf("%s: trailing JSON", file)
	}
	return nil
}

func (p *project) load() error { return p.loadForCommand(false, false) }

func (p *project) loadForCommand(installIAM, force bool) error {
	for {
		file := filepath.Join(p.root, "kimepop.json")
		if _, err := os.Stat(file); err == nil {
			if err = loadJSON(file, &p.config); err != nil {
				return err
			}
			break
		}
		parent := filepath.Dir(p.root)
		if parent == p.root {
			return fmt.Errorf("no kimepop.json found, run kimepop-go create-project NAME")
		}
		p.root = parent
	}
	if err := p.consumerGrants(); err != nil {
		return err
	}
	if data, err := os.ReadFile(filepath.Join(p.root, seedPath)); err == nil {
		p.iam = true
		p.seed = data
	} else if !os.IsNotExist(err) {
		return err
	}
	if p.IAM && !p.iam {
		return fmt.Errorf("missing role seed %s", seedPath)
	}
	registry, err := loadExtensions(p.root)
	if err != nil {
		return err
	}
	p.extensions = registry
	return p.readModuleSpecs(installIAM, force)
}

func (p *project) readModuleSpecs(installIAM, force bool) error {
	dir := filepath.Join(p.root, "internal/modules")
	return filepath.WalkDir(dir, func(file string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type()&fs.ModeSymlink != 0 {
			return fmt.Errorf("symlink under modules: %s", file)
		}
		if d.IsDir() || !specName(d.Name()) {
			return nil
		}
		key, err := filepath.Rel(dir, filepath.Dir(file))
		if err != nil {
			return err
		}
		key = filepath.ToSlash(key)
		if _, ok := p.specs[key]; ok {
			return fmt.Errorf("multiple specs for %s", key)
		}
		// Only an explicit IAM reset may discard an unreadable preset. Do
		// not parse it or weaken validation on any other project source.
		if installIAM && slices.Contains(presets, key) {
			if !force {
				return fmt.Errorf("%s exists, use generate or add-iam --force", key)
			}
			if d.Name() != strings.TrimSuffix(key, "s")+".spec.json" || !d.Type().IsRegular() {
				return fmt.Errorf("resolve nonstandard IAM source %s before reset", file)
			}
			p.specs[key] = schema.Spec{}
			return nil
		}
		s, err := readSpecUsing(p.root, file, p.extensions)
		if err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
		if !nameRE.MatchString(s.Name) || s.Singular != "" && !pathRE.MatchString(s.Singular) {
			return fmt.Errorf("invalid name in %s", file)
		}
		p.specs[key] = s
		return nil
	})
}

func (p project) resolve() error {
	if documentDriver(p.Database) != "" && (p.Enterprise || p.iam && p.Database != "mysql" && p.Database != "mongodb") {
		return errors.New("enterprise requires postgres or sqlite, and local IAM requires postgres, sqlite, mysql or mongodb")
	}
	paths := map[string]bool{}
	entities := map[string]string{}
	operations := map[string]string{}
	if p.iam && !p.Enterprise {
		for _, op := range strings.Fields("authLogin authLogout authRefresh authMe authChangePassword") {
			operations[op] = "auth"
		}
	}
	for _, key := range slices.Sorted(maps.Keys(p.specs)) {
		m, err := compile(key, p.specs[key], p.modules)
		if err != nil {
			return fmt.Errorf("%s: %w", key, err)
		}
		if prev := entities[strings.ToLower(m.Entity)]; prev != "" {
			return fmt.Errorf("duplicate entity in %s and %s", prev, key)
		}
		entities[strings.ToLower(m.Entity)] = key
		if paths[m.Path] || (path.Dir(key) != "." && (m.BasePath == "bulk" || m.BasePath == "lookup")) {
			return fmt.Errorf("conflicting module path %s", m.Path)
		}
		paths[m.Path] = true
		mux := http.NewServeMux()
		for _, r := range m.Routes {
			op := operationID(m, r)
			if owner, exists := operations[op]; exists {
				return fmt.Errorf("duplicate operationId %s in %s and %s", op, owner, key)
			}
			operations[op] = key
			if err := checkRoute(mux, r.Method+" "+r.Path); err != nil {
				return err
			}
		}
		if p.Database != "postgres" && (m.MaterializedSummary || m.Partitions > 0) {
			return fmt.Errorf("partitions and materialized summaries require PostgreSQL")
		}
		if err := m.ValidateRelease(); err != nil {
			return err
		}
		if err := m.ValidateWork(); err != nil {
			return err
		}
		if m.HasHTTPScenarios() && (p.Enterprise || p.Database != "postgres" && p.Database != "sqlite") {
			return errors.New("HTTP scenarios need a dedicated PostgreSQL or SQLite application")
		}
		if m.Schedule != nil && (p.Enterprise || p.Database != "postgres" && p.Database != "sqlite") {
			return errors.New("deadline worker needs a dedicated PostgreSQL or SQLite application")
		}
		if err := m.ValidatePortal(); err != nil {
			return err
		}
		if m.ExistingTable != nil && (p.Database != "postgres" || p.Enterprise) {
			return errors.New("existing tables require dedicated PostgreSQL")
		}
		if err := m.ValidateStorage(); err != nil {
			return err
		}
		if err := checkIndexes(m); err != nil {
			return err
		}
		for _, field := range slices.Sorted(maps.Keys(p.Actor)) {
			if p.Actor[field].Index {
				m.ActorIndexes = append(m.ActorIndexes, field)
			}
		}
		if m.PrivacySubject != "" && !p.Enterprise {
			return fmt.Errorf("privacySubject requires enterprise identity")
		}
		if documentDriver(p.Database) != "" {
			if err := adapters.ValidateDocument(m, p.Database); err != nil {
				return fmt.Errorf("%s: %w", key, err)
			}
		}
		m.Enterprise = p.Enterprise
		p.modules[key] = m
	}
	if p.iam {
		for _, key := range presets {
			m, ok := p.modules[key]
			if !ok || m.Entity != strings.TrimSuffix(key, "s") {
				return fmt.Errorf("missing IAM module %s", key)
			}
			if err := validateIAM(m); err != nil {
				return err
			}
			m.IAM = true
			m.Enterprise = p.Enterprise
			p.modules[key] = m
		}
		if paths["/api/v1/auth"] {
			return fmt.Errorf("auth path reserved by IAM")
		}
	}
	return p.resolveLinks()
}

func checkRoute(mux *http.ServeMux, pattern string) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("invalid route %s: %v", pattern, p)
		}
	}()
	mux.HandleFunc(pattern, func(http.ResponseWriter, *http.Request) {})
	return nil
}

func (p config) validateActor() error {
	for _, field := range slices.Concat(p.ActorFields, slices.Sorted(maps.Keys(p.Actor))) {
		if f, ok := p.Actor[field]; ok && (!slices.Contains([]string{"string", "number", "boolean", "date"}, f.Type) || f.Array) {
			if f.Array {
				return fmt.Errorf("actor field %q must be scalar", field)
			}
			return fmt.Errorf("actor field %q has unknown type %q", field, f.Type)
		}
		if !actionRE.MatchString(field) {
			return fmt.Errorf("actor field %q must use camelCase", field)
		}
		switch field {
		case "userId", "fullName", "email":
			return fmt.Errorf("actor field %q is provided by core", field)
		case "permissions", "sub", "exp", "iat", "nbf", "iss", "aud", "jti":
			return fmt.Errorf("actor field %q collides with a reserved JWT claim", field)
		case "password", "token", "passwordHash", "refreshTokenHash", "secret":
			return fmt.Errorf("actor field %q is reserved for sensitive data", field)
		}
	}
	return nil
}
