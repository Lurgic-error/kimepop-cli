package migration

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

var restoreName = regexp.MustCompile("^[a-z][a-z0-9_]{0,62}$")

// RestorePostgres only accepts managed custom dumps from trusted storage.
// A PostgreSQL archive can contain executable database objects. A checksum
// supplied by the same untrusted source as the dump is not sufficient.
func (p Project) RestorePostgres(ctx context.Context, dest, expected string, dry bool, out io.Writer) (result error) {
	started := time.Now()
	source := os.Getenv("KIMEPOP_BACKUP_PATH")
	digest, err := hex.DecodeString(expected)
	if p.Driver != "postgres" || err != nil || len(digest) != sha256.Size || !restoreName.MatchString(dest) || strings.HasPrefix(dest, "template") || dest == "postgres" {
		return errors.New("expected fresh PostgreSQL database name and trusted SHA-256")
	}
	info, err := os.Lstat(source)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("invalid PostgreSQL backup")
	}
	dsn := os.Getenv("DATABASE_URL")
	cfg, err := pgx.ParseConfig(dsn)
	if dsn == "" || err != nil || cfg.Database == dest || cfg.TLSConfig != nil || len(cfg.Fallbacks) > 0 || cfg.RuntimeParams["search_path"] != "" || !strings.HasPrefix(cfg.Host, "/") {
		return errors.New("restore requires a separate local PostgreSQL maintenance connection")
	}
	if dry {
		fmt.Fprintln(out, "would check archive and migration history in an isolated PostgreSQL database")
		return nil
	}
	// Stage the verified bytes privately. The operator's source path may be
	// replaced between verification and pg_restore.
	src, err := os.Open(source)
	if err != nil {
		return errors.New("cannot open backup")
	}
	defer src.Close()
	f, err := os.CreateTemp("", "kimepop-restore-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if err = p.copySnapshot(ctx, f, src, expected); err != nil {
		return errors.New("archive checksum mismatch")
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		return err
	}
	admin, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return errors.New("cannot connect to maintenance database")
	}
	defer admin.Close(context.Background())
	var exists bool
	if err = admin.QueryRow(ctx, "SELECT EXISTS(SELECT FROM pg_database WHERE datname=$1)", dest).Scan(&exists); err != nil || exists {
		return errors.New("restore destination unavailable")
	}
	name := "kp_restore_" + strings.ToLower(rand.Text())
	stage := pgx.Identifier{name}.Sanitize()
	if _, err = admin.Exec(ctx, "CREATE DATABASE "+stage+" TEMPLATE template0"); err != nil {
		return errors.New("cannot create staging database")
	}
	published := false
	defer func() {
		if !published {
			cleanup, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if _, err := admin.Exec(cleanup, "DROP DATABASE "+stage); err != nil {
				result = errors.Join(result, fmt.Errorf("manual cleanup required for %s", name))
			}
		}
	}()
	if _, err = admin.Exec(ctx, "REVOKE ALL ON DATABASE "+stage+" FROM PUBLIC"); err != nil {
		return errors.New("cannot isolate staging database")
	}
	cmd := exec.CommandContext(ctx, "pg_restore", "--no-password", "--single-transaction", "--exit-on-error", "--no-owner", "--no-privileges", "--no-tablespaces", "--no-subscriptions", "--no-publications", "--dbname", name)
	cmd.Env = []string{"PGHOST=" + cfg.Host, "PGPORT=" + strconv.Itoa(int(cfg.Port)), "PGUSER=" + cfg.User, "PGPASSWORD=" + cfg.Password}
	cmd.Stdin = f
	if err = cmd.Run(); err != nil {
		return errors.New("local pg_restore failed")
	}
	target := cfg.Copy()
	target.Database = name
	p.restorePath = stdlib.RegisterConnConfig(target)
	defer stdlib.UnregisterConnConfig(p.restorePath)
	if err = p.Run(ctx, []string{"verify"}, false, io.Discard); err != nil {
		return errors.New("restored database failed migration verification")
	}
	if _, err = admin.Exec(ctx, "ALTER DATABASE "+stage+" RENAME TO "+pgx.Identifier{dest}.Sanitize()); err != nil {
		return errors.New("cannot publish verified database")
	}
	published = true
	reportRecovery(out, started)
	fmt.Fprintln(out, "restored verified PostgreSQL snapshot, review ownership and grants before use")
	return nil
}
