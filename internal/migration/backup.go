package migration

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"

	"github.com/jackc/pgx/v5"
)

// Snapshot uses SQLite's consistent copy operation or a matching PostgreSQL
// client. Pass secrets through the child environment, never process arguments.
func snapshot(ctx context.Context, db *sql.DB, pg bool, dsn, path string, out io.Writer) error {

	if path == "" {
		return errors.New("set KIMEPOP_BACKUP_PATH to a new file in protected storage")
	}
	dst, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errors.New("backup destination unavailable")
	}
	success := false
	defer func() {
		dst.Close()
		if !success {
			os.Remove(path)
		}
	}()
	if pg {
		cfg, err := pgx.ParseConfig(dsn)
		if err != nil || cfg.TLSConfig != nil || len(cfg.Fallbacks) > 0 || cfg.RuntimeParams["search_path"] != "" {
			return errors.New("use the approved PostgreSQL backup workflow for TLS, failover or custom schema connections")
		}
		if len(cfg.Host) == 0 || cfg.Host[0] != '/' {
			return errors.New("built-in pg_dump requires a local Unix socket")
		}
		cmd := exec.CommandContext(ctx, "pg_dump", "--format=custom", "--no-password")
		cmd.Env = []string{"PGHOST=" + cfg.Host, "PGPORT=" + strconv.Itoa(int(cfg.Port)), "PGDATABASE=" + cfg.Database, "PGUSER=" + cfg.User, "PGPASSWORD=" + cfg.Password}
		cmd.Stdout = dst
		if cmd.Run() != nil {
			return errors.New("local pg_dump failed")
		}
	} else {
		if _, err = db.ExecContext(ctx, "VACUUM INTO $1", path); err != nil {
			return errors.New("SQLite snapshot failed")
		}
	}
	info, err := dst.Stat()
	if err != nil || info.Size() == 0 || dst.Sync() != nil {
		return errors.New("incomplete backup")
	}
	success = true
	fmt.Fprintln(out, "snapshot bytes", info.Size())
	return nil
}
