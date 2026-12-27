package scaffold

import (
	"crypto/sha256"
	"database/sql"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestProtectedPostgresRestore(t *testing.T) {
	bin := os.Getenv("KIMEPOP_POSTGRES_BIN")
	if bin == "" {
		t.Skip("set KIMEPOP_POSTGRES_BIN")
	}
	dir, err := os.MkdirTemp("/tmp", "kp-backup-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	invoke := func(name string, args ...string) {
		t.Helper()
		c := exec.Command(filepath.Join(bin, name), args...)
		c.Env = []string{"PATH=" + bin + ":/usr/bin:/bin", "LC_ALL=C"}
		if data, err := c.CombinedOutput(); err != nil {
			t.Fatal(err, string(data))
		}
	}
	invoke("initdb", "-D", dir+"/db", "-U", "recovery", "--no-locale", "-A", "trust")
	invoke("pg_ctl", "-D", dir+"/db", "-l", dir+"/db.log", "-o", "-h '' -k "+dir+" -p 55495", "-w", "start")
	defer invoke("pg_ctl", "-D", dir+"/db", "-m", "fast", "-w", "stop")
	t.Chdir(t.TempDir())
	run(t, true, "new", "orders")
	t.Chdir("orders")
	run(t, true, "m", "invoice")
	dsn := "host=" + dir + " port=55495 user=recovery sslmode=disable dbname="
	t.Setenv("DATABASE_URL", dsn+"postgres")
	t.Setenv("KIMEPOP_BACKUP_PATH", "snapshot")
	run(t, true, "migrate", "create", "initial")
	run(t, true, "migrate", "apply")
	db, err := sql.Open("pgx", dsn+"postgres")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("CREATE TABLE check_restore AS SELECT 23 AS marker"); err != nil {
		t.Fatal(err)
	}
	run(t, true, "backup")
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte(read(t, "snapshot"))))
	run(t, true, "restore", "copy", hash, "--dry-run")
	run(t, false, "restore", "postgres", hash)
	run(t, false, "restore", "copy", strings.Repeat("0", 64))
	run(t, false, "restore", "copy;bad", hash)
	run(t, true, "restore", "copy", hash)
	run(t, false, "restore", "copy", hash)
	t.Setenv("DATABASE_URL", dsn+"copy")
	run(t, true, "migrate", "verify")
	copied, err := sql.Open("pgx", dsn+"copy")
	if err != nil {
		t.Fatal(err)
	}
	defer copied.Close()
	var n int
	if err = copied.QueryRow("SELECT marker FROM check_restore").Scan(&n); err != nil || n != 23 {
		t.Fatal(err, n)
	}
	write(t, "snapshot", "not a dump")
	run(t, false, "restore", "bad", fmt.Sprintf("%x", sha256.Sum256([]byte("not a dump"))))
	if err = db.QueryRow("SELECT count(*) FROM pg_database WHERE datname='bad' OR datname LIKE 'kp_restore_%'").Scan(&n); err != nil || n != 0 {
		t.Fatal("failed restore leaked a database", err, n)
	}
}
