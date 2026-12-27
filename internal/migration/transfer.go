package migration

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
)

var errTransfer = errors.New("tenant transfer failed. Verify scope, archive, schema and destination isolation")

const maxFrame = 32 << 20

type archive struct {
	file   *os.File
	reader io.Reader
	cipher cipher.AEAD
	index  uint32
	review *tenantReview
}

// Derive an independent file key. Bind the scope and migration revision to
// the key and authenticate row position, table and column order on every frame.
func keyedArchive(file *os.File, scope []byte, restore bool, env string) (*archive, error) {
	return openArchive(file, file, scope, restore, env)
}
func openArchive(file *os.File, reader io.Reader, scope []byte, restore bool, env string) (*archive, error) {
	master, err := base64.StdEncoding.DecodeString(os.Getenv(env))
	defer clear(master)
	if err != nil || len(master) != 32 {
		return nil, errTransfer
	}
	salt := make([]byte, 32)
	if restore {
		if _, err = io.ReadFull(reader, salt); err != nil {
			return nil, errTransfer
		}
	} else {
		rand.Read(salt)
		if _, err = file.Write(salt); err != nil {
			return nil, errTransfer
		}
	}
	key, err := hkdf.Key(sha256.New, master, salt, string(scope), 32)
	if err != nil {
		return nil, errTransfer
	}
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	return &archive{file: file, reader: reader, cipher: aead}, err
}

func (a *archive) frame(label string, raw []byte, restore bool) ([]byte, error) {
	a.index++
	if a.index == 0 {
		return nil, errTransfer
	}
	if !restore && a.review != nil {
		return nil, a.review.observe(label, raw)
	}
	aad := binary.BigEndian.AppendUint32([]byte(label), a.index)
	var header [4]byte
	if !restore {
		if len(raw)+a.cipher.Overhead() > maxFrame {
			return nil, errTransfer
		}
		body := a.cipher.Seal(nil, nil, raw, aad)
		binary.BigEndian.PutUint32(header[:], uint32(len(body)))
		if _, err := a.file.Write(header[:]); err != nil {
			return nil, err
		}
		_, err := a.file.Write(body)
		return nil, err
	}
	if _, err := io.ReadFull(a.reader, header[:]); err != nil {
		return nil, err
	}
	size := binary.BigEndian.Uint32(header[:])
	if size > maxFrame || size < uint32(a.cipher.Overhead()) {
		return nil, errTransfer
	}
	body := make([]byte, size)
	if _, err := io.ReadFull(a.reader, body); err != nil {
		return nil, err
	}
	decoded, err := a.cipher.Open(nil, nil, body, aad)
	if err == nil && a.review != nil {
		err = a.review.observe(label, decoded)
	}
	return decoded, err
}

func (p Project) transfer(ctx context.Context, tx *sql.Tx, history []string, tenant, service string, rev revision, restore bool, out io.Writer) error {
	path := os.Getenv("KIMEPOP_TRANSFER_PATH")
	flags := os.O_WRONLY | os.O_CREATE | os.O_EXCL
	var original os.FileInfo
	if restore {
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			return errTransfer
		}
		original = info
		flags = os.O_RDONLY
	}
	if path == "" {
		return errTransfer
	}
	file, err := os.OpenFile(path, flags, 0600)
	if err != nil {
		return errTransfer
	}
	success := false
	defer func() {
		file.Close()
		if !restore && !success {
			if current, err := os.Lstat(path); err == nil && original != nil && os.SameFile(original, current) {
				os.Remove(path)
			}
		}
	}()
	stat, err := file.Stat()
	if !restore {
		original = stat
	}
	if err != nil || !os.SameFile(original, stat) || !stat.Mode().IsRegular() || stat.Mode().Perm()&0077 != 0 {
		return errTransfer
	}
	scope, _ := json.Marshal([]string{"kimepop-tenant-v1", tenant, service, p.Name, p.Driver, rev.hash})
	var reader io.Reader = file
	sum := sha256.New()
	if restore && p.tenantReview != nil {
		reader = io.TeeReader(file, sum)
	}
	a, err := openArchive(file, reader, scope, restore, "KIMEPOP_TRANSFER_KEY")
	if err != nil {
		return errTransfer
	}
	var owner, audience string
	if tx.QueryRowContext(ctx, "SELECT tenant,service FROM kp_scope WHERE singleton=1").Scan(&owner, &audience) != nil || owner != tenant || audience != service {
		return errTransfer
	}
	if !restore && p.checkRecords(ctx, tx) != nil {
		return errTransfer
	}
	tables, err := transferTables(ctx, tx, p.Driver == "postgres")
	if err != nil {
		return errTransfer
	}
	if restore && p.tenantReview != nil {
		if err := p.reviewImport(ctx, tx, history, tenant, service, tables, rev, a, sum); err != nil || p.tenantReview.preview() {
			return err
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return errTransfer
		}
		sum.Reset()
		a, err = openArchive(file, reader, scope, true, "KIMEPOP_TRANSFER_KEY")
		if err != nil {
			return errTransfer
		}
	}
	for _, table := range tables {
		if err := a.table(ctx, tx, table, restore, p.Driver == "postgres"); err != nil {
			return errTransfer
		}
	}
	end, err := a.frame("end", nil, restore)
	if err != nil || len(end) != 0 {
		return errTransfer
	}
	if restore {
		var b [1]byte
		if _, err := file.Read(b[:]); err != io.EOF {
			return errTransfer
		}
		if p.tenantReview != nil && p.tenantReview.SHA256 != hex.EncodeToString(sum.Sum(nil)) {
			return errTransfer
		}
		if slices.Contains(tables, "kp_counts") {
			if _, err = tx.ExecContext(ctx, "UPDATE kp_counts SET records=(SELECT count(*) FROM kp_records WHERE kp_records.module=kp_counts.module)"); err != nil {
				return errTransfer
			}
		}
		for _, m := range p.Modules {
			if m.MaterializedSummary {
				suffix := strings.ToLower(strings.ReplaceAll(m.Key, "/", "_"))
				if _, err = tx.ExecContext(ctx, "REFRESH MATERIALIZED VIEW kp_summary_"+suffix); err != nil {
					return errTransfer
				}
			}
		}
		if p.checkRecords(ctx, tx) != nil {
			return errTransfer
		}
	} else if file.Sync() != nil {
		return errTransfer
	}
	operation := "tenant-export"
	if restore {
		operation = "tenant-import"
	}
	if record(ctx, tx, rev, operation, time.Now().UTC().Format(time.RFC3339Nano)) != nil || tx.Commit() != nil {
		return errTransfer
	}
	success = true
	fmt.Fprintln(out, "verified tenant transfer", rev.hash)
	return nil
}

// Identifiers come exclusively from the locally verified service catalog.
// Never accept SQL or a table/column name from an input archive.
var transferTable = regexp.MustCompile(`^kp_(records|files|audit|inbox|outbox|login_budget|revocations|receipts|sequences|number_register|counts|(entity|native)_[a-z0-9_]+)$`)
var transferColumn = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*$`)

func transferTables(ctx context.Context, tx *sql.Tx, pg bool) ([]string, error) {
	q := "SELECT name FROM sqlite_master WHERE type='table' AND substr(name,1,3)='kp_'"
	if pg {
		q = "SELECT relname FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relkind IN ('r','p') AND NOT relispartition AND left(relname,3)='kp_'"
	}
	rows, err := tx.QueryContext(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var names []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		switch name {
		case "kp_scope", "kp_migrations", "kp_migration_events", "kp_records":
			continue
		}
		if !transferTable.MatchString(name) {
			return nil, errTransfer
		}
		names = append(names, name)
	}
	slices.Sort(names)
	return append([]string{"kp_records"}, names...), rows.Err()
}

func (a *archive) table(ctx context.Context, tx *sql.Tx, name string, restore, pg bool) error {
	if restore {
		if pg && a.review == nil {
			if _, err := tx.ExecContext(ctx, "LOCK TABLE "+name+" IN ACCESS EXCLUSIVE MODE"); err != nil {
				return err
			}
		}
		var used bool
		condition := ""
		if name == "kp_counts" {
			condition = " WHERE records<>0"
		}
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM "+name+condition+")").Scan(&used); err != nil || used {
			return errTransfer
		}
	}
	if name == "kp_counts" {
		return nil
	}
	query := "SELECT name FROM pragma_table_xinfo($1) WHERE hidden=0 ORDER BY cid"
	if pg {
		query = "SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=$1 AND is_generated='NEVER' ORDER BY ordinal_position"
	}
	columns, err := tx.QueryContext(ctx, query, name)
	if err != nil {
		return err
	}
	defer columns.Close()
	var cols, selectors, binds []string
	blob := -1
	for columns.Next() {
		var col string
		if err := columns.Scan(&col); err != nil || !transferColumn.MatchString(col) {
			return errTransfer
		}
		if name == "kp_outbox" && col == "seq" {
			continue
		}
		quoted := "\"" + col + "\""
		selector := "CAST(" + quoted + " AS TEXT)"
		if name == "kp_files" && col == "body" {
			selector = quoted
			blob = len(cols)
		}
		cols = append(cols, quoted)
		selectors = append(selectors, selector)
		binds = append(binds, fmt.Sprintf("$%d", len(cols)))
	}
	if err := columns.Err(); err != nil || len(cols) == 0 {
		return errTransfer
	}
	label := name + "(" + strings.Join(cols, ",") + ")"
	if restore {
		var stmt *sql.Stmt
		if a.review == nil {
			stmt, err = tx.PrepareContext(ctx, "INSERT INTO "+label+" VALUES ("+strings.Join(binds, ",")+")")
			if err != nil {
				return err
			}
			defer stmt.Close()
		}
		for {
			raw, err := a.frame(label, nil, true)
			if err != nil || len(raw) == 0 {
				return err
			}
			var values [][]byte
			if json.Unmarshal(raw, &values) != nil || len(values) != len(cols) {
				return errTransfer
			}
			if a.review != nil {
				continue
			}
			args := make([]any, len(cols))
			for i, v := range values {
				if v == nil {
					continue
				}
				if i == blob {
					args[i] = v
				} else {
					args[i] = string(v)
				}
			}
			if _, err := stmt.ExecContext(ctx, args...); err != nil {
				return err
			}
		}
	}
	q := "SELECT " + strings.Join(selectors, ",") + " FROM " + name
	if name == "kp_outbox" {
		q += " ORDER BY seq"
	}
	rows, err := tx.QueryContext(ctx, q)
	if err != nil {
		return err
	}
	defer rows.Close()
	values := make([][]byte, len(cols))
	targets := make([]any, len(cols))
	for i := range values {
		targets[i] = &values[i]
	}
	for rows.Next() {
		if err := rows.Scan(targets...); err != nil {
			return err
		}
		raw, err := json.Marshal(values)
		if err != nil {
			return err
		}
		if _, err = a.frame(label, raw, false); err != nil {
			return err
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	_, err = a.frame(label, nil, false)
	return err
}
