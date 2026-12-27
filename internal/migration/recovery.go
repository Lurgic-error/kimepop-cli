package migration

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

var errRecovery = errors.New("backup integrity or key verification failed")

func verifyAttachments(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, "SELECT f.id,f.info,f.body,r.id FROM kp_files f LEFT JOIN kp_records r ON r.module=f.module AND r.id=f.parent")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, parent string
		var raw, body []byte
		var info app.FileInfo
		if rows.Scan(&id, &raw, &body, &parent) != nil || json.Unmarshal(raw, &info) != nil || info.ID != id || (info.Size != 0 || info.SHA256 != "") && info.Size != len(body) || info.SHA256 != "" && info.SHA256 != digest(body) {
			return errors.New("attachment recovery mismatch")
		}
	}
	return rows.Err()
}

func (p Project) backupScope() []byte {
	b, _ := json.Marshal([]string{"kimepop-snapshot-v1", p.Name, p.Driver, os.Getenv("TENANT_ID"), os.Getenv("JWT_AUDIENCE")})
	return b
}
func (p Project) backup(ctx context.Context, db *sql.DB, pg bool, dsn string, out io.Writer) error {
	path := os.Getenv("KIMEPOP_BACKUP_PATH")
	started := time.Now().UTC()
	_, encrypted := os.LookupEnv("KIMEPOP_BACKUP_KEY")
	if !encrypted {
		return snapshot(ctx, db, pg, dsn, path, out)
	}
	if path == "" {
		return errRecovery
	}
	dir, err := os.MkdirTemp(filepath.Dir(path), ".snapshot-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	file, err := os.OpenFile(filepath.Join(dir, "archive"), os.O_CREATE|os.O_RDWR|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	a, err := keyedArchive(file, p.backupScope(), false, "KIMEPOP_BACKUP_KEY")
	if err != nil {
		return errRecovery
	}
	raw := filepath.Join(dir, "dump")
	if err = snapshot(ctx, db, pg, dsn, raw, io.Discard); err != nil {
		return err
	}
	src, err := os.Open(raw)
	if err != nil {
		return err
	}
	defer src.Close()
	buf := make([]byte, 1<<20)
	defer clear(buf)
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		n, readErr := src.Read(buf)
		if n > 0 {
			if _, err = a.frame("snapshot", buf[:n], false); err != nil {
				return err
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return readErr
		}
	}
	if _, err = a.frame("snapshot", nil, false); err != nil {
		return err
	}
	if err = file.Sync(); err != nil {
		return err
	}
	if _, err = file.Seek(0, 0); err != nil {
		return err
	}
	hash := sha256.New()
	n, err := io.Copy(hash, file)
	if err != nil {
		return err
	}
	if err = os.Link(file.Name(), path); err != nil {
		return err
	}
	return json.NewEncoder(out).Encode(map[string]any{"project": p.Name, "driver": p.Driver, "recoveryPoint": started, "bytes": n, "sha256": hex.EncodeToString(hash.Sum(nil)), "encrypted": true})
}

// The independent digest covers the original archive. The authenticated
// empty terminator is mandatory even when the source ends on a frame boundary.
func (p Project) copySnapshot(ctx context.Context, dst, src *os.File, expected string) error {
	hash := sha256.New()
	if _, err := io.Copy(hash, src); err != nil || !strings.EqualFold(expected, hex.EncodeToString(hash.Sum(nil))) {
		return errRecovery
	}
	if _, err := src.Seek(0, 0); err != nil {
		return err
	}
	if _, ok := os.LookupEnv("KIMEPOP_BACKUP_KEY"); !ok {
		hash.Reset()
		if _, err := io.Copy(io.MultiWriter(dst, hash), src); err != nil || !strings.EqualFold(expected, hex.EncodeToString(hash.Sum(nil))) {
			return errRecovery
		}
		return nil
	}
	a, err := keyedArchive(src, p.backupScope(), true, "KIMEPOP_BACKUP_KEY")
	if err != nil {
		return errRecovery
	}
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		data, err := a.frame("snapshot", nil, true)
		if err != nil {
			return errRecovery
		}
		if len(data) == 0 {
			var b [1]byte
			if _, err := src.Read(b[:]); err != io.EOF {
				return errRecovery
			}
			return nil
		}
		_, err = dst.Write(data)
		clear(data)
		if err != nil {
			return err
		}
	}
}
func reportRecovery(out io.Writer, started time.Time) {
	fmt.Fprintln(out, "recoveryMillis", time.Since(started).Milliseconds())
}
