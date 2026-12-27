package scaffold

import (
	"context"
	"errors"
	"io"
	"os"
	"regexp"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/migration"
)

// No connection, workspace profile, destination URL or command can be
// supplied through this message. The Go CLI owns the service and revision.
type DocumentCopy struct {
	Root     string `json:"-"`
	Name     string `json:"name"`
	Driver   string `json:"driver"`
	Revision string `json:"revision"`
	Target   string `json:"target,omitempty"`
	Approved string `json:"approved,omitempty"`
	DryRun   bool   `json:"dryRun"`
}

type DocumentCopyRunner func(context.Context, DocumentCopy, io.Writer) error

func documentCopy(ctx context.Context, p migration.Project, cmd string, args []string, o options, out io.Writer) error {
	if o.ambiguousCopy {
		return errors.New("use --dry-run once to preview a database copy")
	}
	if cmd == "migrate" && len(args) != 1 {
		return errors.New("expected migrate backup [--dry-run]")
	}
	if p.Enterprise || os.Getenv("TENANT_ID") != "" || os.Getenv("SERVICE_PURPOSE") != "" ||
		os.Getenv("OIDC_DISCOVERY") == "true" || strings.EqualFold(os.Getenv("AUTH_MODE"), "oidc") {
		return errors.New("use the scoped tenant or enterprise backup workflow")
	}
	for _, name := range os.Environ() {
		if strings.HasPrefix(name, "KIMEPOP_OIDC_") || strings.HasPrefix(name, "KIMEPOP_TENANT_MODE=") {
			return errors.New("use the scoped tenant or enterprise backup workflow")
		}
	}
	if _, encrypted := os.LookupEnv("KIMEPOP_BACKUP_KEY"); encrypted {
		return errors.New("use an approved encrypted backup tool for this profile")
	}
	if d := os.Getenv("DB_DRIVER"); d != "" && d != p.Driver {
		return errors.New("check DB_DRIVER against the service database")
	}
	if os.Getenv("KIMEPOP_BACKUP_PATH") == "" {
		return errors.New("set KIMEPOP_BACKUP_PATH to a file in protected storage")
	}
	job := DocumentCopy{Root: p.Root, Name: p.Name, Driver: p.Driver, DryRun: o.dry}
	if cmd == "restore" {
		if len(args) != 2 || !regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,45}$`).MatchString(args[0]) ||
			!regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(args[1]) {
			return errors.New("choose a new database name and supply a trusted lowercase SHA-256 checksum")
		}
		job.Target, job.Approved = args[0], args[1]
	}
	head, err := p.DocumentCopyRevision()
	if err != nil {
		return err
	}
	job.Revision = head
	if o.documentCopy == nil {
		return errors.New("document backup and restore require the installed kimepop-go CLI and matching Node companion")
	}
	return o.documentCopy(ctx, job, out)
}
