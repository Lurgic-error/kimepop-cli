//go:build sqlprofiles

package adapters

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// This test writes through the runtime role. Even a direct invocation
// outside the test runner must have the local, synthetic fixture shape.
func vendorRuntimeScope(engine, raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != engine || u.User == nil || u.Fragment != "" {
		return false
	}
	password, _ := u.User.Password()
	login := u.User.Username()
	port, err := strconv.Atoi(u.Port())
	if err != nil || port < 1024 || port > 65535 || u.Host != "127.0.0.1:"+strconv.Itoa(port) ||
		!regexp.MustCompile(`^[A-Za-z0-9_-]{24,96}$`).MatchString(password) {
		return false
	}
	switch engine {
	case "oracle":
		return regexp.MustCompile(`^KPR[A-F0-9]{16}$`).MatchString(login) &&
			u.EscapedPath() == "/FREEPDB1" && u.RawQuery == ""
	case "sqlserver":
		return regexp.MustCompile(`^kpruntime_[a-f0-9]{16}$`).MatchString(login) &&
			u.Path == "" && u.RawQuery == "database=kpvendor_"+strings.TrimPrefix(login, "kpruntime_")+"&encrypt=true"
	}
	return false
}

func TestVendorRuntimeScope(t *testing.T) {
	password := rand.Text() + rand.Text()
	for _, test := range []struct{ engine, login, suffix string }{
		{"oracle", "KPR1234567812345678", "/FREEPDB1"},
		{"sqlserver", "kpruntime_1234567812345678", "?database=kpvendor_1234567812345678&encrypt=true"},
	} {
		dsn := func(login, host, suffix string) string {
			return test.engine + "://" + url.UserPassword(login, password).String() + "@" + host + suffix
		}
		const local = "127.0.0.1:51501"
		if !vendorRuntimeScope(test.engine, dsn(test.login, local, test.suffix)) {
			t.Error("isolated runtime fixture rejected")
		}
		for _, invalid := range []string{
			dsn(test.login, "example.org:51501", test.suffix),
			dsn(test.login, "127.0.0.1:0", test.suffix),
			dsn("installer", local, test.suffix),
			dsn(test.login, local, test.suffix+"&trustservercertificate=true"),
			dsn(test.login, local, "?database=master"),
			dsn(test.login, local, "/FREE"),
		} {
			if vendorRuntimeScope(test.engine, invalid) {
				t.Error("unsafe target accepted")
			}
		}
	}
}

// TestLiveVendorRuntime is opt-in and uses the generated service's own
// non-owner login. The installer is never handed to the generated server.
func TestLiveVendorRuntime(t *testing.T) {
	engine := os.Getenv("KIMEPOP_TEST_VENDOR")
	dsn := os.Getenv("KIMEPOP_TEST_VENDOR_RUNTIME")
	if !vendorRuntimeScope(engine, dsn) {
		t.Fatal("expected an isolated SQL Server or Oracle fixture")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	scope := "runtime-" + rand.Text()
	open := func() ManagedSQL {
		db, err := OpenDocument(ctx, engine, dsn, scope, nil)
		if err != nil {
			t.Fatal("runtime principal could not open managed storage")
		}
		t.Cleanup(func() { db.DB.Close() })
		return db
	}
	repo := open()
	// Check identity and effective privileges without executing DDL, which
	// would implicitly commit a transaction on Oracle.
	check := `SELECT CASE WHEN USER_NAME() <> OBJECT_SCHEMA_NAME(OBJECT_ID('kp_documents','U'))
		AND HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','CREATE TABLE')=0
		AND HAS_PERMS_BY_NAME('kp_documents','OBJECT','ALTER')=0
		THEN 1 ELSE 0 END`
	if engine == "oracle" {
		check = `SELECT CASE WHEN SYS_CONTEXT('USERENV','CURRENT_SCHEMA') <> USER
			AND NOT EXISTS (SELECT 1 FROM session_privs WHERE privilege IN
				('CREATE TABLE','CREATE ANY TABLE','ALTER ANY TABLE','DROP ANY TABLE'))
			THEN 1 ELSE 0 END FROM dual`
	}
	var limited int
	if err := repo.DB.QueryRowContext(ctx, check).Scan(&limited); err != nil || limited != 1 {
		t.Fatal("expected a separate principal without schema management rights")
	}
	stop := errors.New("intentional rollback")
	write := func(tx app.Tx) error {
		return tx.Save("items", "one", 1, app.Record{"name": "initial", "version": 1})
	}
	err := repo.Transaction(ctx, func(tx app.Tx) error {
		if err := write(tx); err != nil {
			return err
		}
		if err := tx.Audit(app.Event{Module: "items", ID: "one", Version: 1, EventID: rand.Text()}); err != nil {
			return err
		}
		return stop
	})
	if !errors.Is(err, stop) {
		t.Fatal("expected rollback")
	}
	assertState := func(db ManagedSQL, want string, audits int) {
		t.Helper()
		if err := db.Preview(ctx, func(r app.Reader) error {
			row, err := r.Get("items", "one")
			if want == "" {
				if !errors.Is(err, app.ErrNotFound) {
					return errors.New("unexpected record")
				}
			} else if err != nil || row["name"] != want {
				return errors.New("unexpected durable record")
			}
			return nil
		}); err != nil {
			t.Fatal("unexpected record after transaction")
		}
		var count int
		stmt := "SELECT COUNT(*) FROM kp_documents WHERE bucket=@p1"
		if engine == "oracle" {
			stmt = "SELECT COUNT(*) FROM kp_documents WHERE bucket=:p1"
		}
		if err := db.DB.QueryRowContext(ctx, stmt, sql.Named("p1", key("audit", scope))).Scan(&count); err != nil || count != audits {
			t.Fatal("record and audit were not atomic")
		}
	}
	assertState(repo, "", 0)
	if err := repo.Transaction(ctx, func(tx app.Tx) error {
		if err := write(tx); err != nil {
			return err
		}
		return tx.Audit(app.Event{Module: "items", ID: "one", Version: 1, EventID: rand.Text()})
	}); err != nil {
		t.Fatal("runtime create and audit")
	}
	if err := repo.DB.Close(); err != nil {
		t.Fatal("close initial connection pool")
	}
	reopened := open()
	assertState(reopened, "initial", 1)
	if err := reopened.Transaction(ctx, func(tx app.Tx) error {
		return tx.Save("items", "one", 2, app.Record{"name": "updated", "version": 2})
	}); err != nil {
		t.Fatal("runtime update")
	}
	assertState(reopened, "updated", 1)
	if err := reopened.Transaction(ctx, func(tx app.Tx) error {
		return tx.Delete("items", "one", 2)
	}); err != nil {
		t.Fatal("runtime delete")
	}
	assertState(reopened, "", 1)
}
