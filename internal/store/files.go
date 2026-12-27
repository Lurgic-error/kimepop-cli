package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

func migrateFiles(ctx context.Context, tx ddlExecutor, postgres bool) error {
	binary := "BLOB"
	if postgres {
		binary = "BYTEA"
	}
	_, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS kp_files (
 module TEXT NOT NULL, parent TEXT NOT NULL, id TEXT NOT NULL,
 info TEXT NOT NULL, body `+binary+` NOT NULL, PRIMARY KEY(module,parent,id),
 FOREIGN KEY(module,parent) REFERENCES kp_records(module,id) ON DELETE CASCADE)`)
	if postgres || err != nil {
		return err
	}
	// SQLite foreign key enforcement is connection-specific. Preserve cleanup
	// even after reconnecting with a DSN that leaves it disabled.
	_, err = tx.ExecContext(ctx, `CREATE TRIGGER IF NOT EXISTS kp_delete_files AFTER DELETE ON kp_records
 BEGIN DELETE FROM kp_files WHERE module=OLD.module AND parent=OLD.id; END`)
	return err
}

func (t transaction) PutFile(module, parent string, info app.FileInfo, body []byte) error {
	if t.preservation.Held(module, parent) {
		return app.ErrPreserved
	}
	if info.SHA256 == "" {
		info.Size = len(body)
		info.SHA256 = fmt.Sprintf("%x", sha256.Sum256(body))
	}
	raw, err := json.Marshal(info)
	if err != nil {
		return err
	}
	_, err = t.ExecContext(t.ctx, "INSERT INTO kp_files(module,parent,id,info,body) VALUES($1,$2,$3,$4,$5)", module, parent, info.ID, string(raw), body)
	return err
}
func (t transaction) ListFiles(module, parent string) ([]app.FileInfo, error) {
	rows, err := t.QueryContext(t.ctx, "SELECT info FROM kp_files WHERE module=$1 AND parent=$2 ORDER BY id", module, parent)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []app.FileInfo{}
	for rows.Next() {
		var raw []byte
		var info app.FileInfo
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &info); err != nil {
			return nil, err
		}
		out = append(out, info)
	}
	return out, rows.Err()
}
func (t transaction) GetFile(module, parent, id string) (app.FileInfo, []byte, error) {
	var info app.FileInfo
	var body, raw []byte
	err := t.QueryRowContext(t.ctx, "SELECT info,body FROM kp_files WHERE module=$1 AND parent=$2 AND id=$3", module, parent, id).Scan(&raw, &body)
	if errors.Is(err, sql.ErrNoRows) {
		err = app.ErrNotFound
	}
	if err != nil {
		return info, nil, err
	}
	err = json.Unmarshal(raw, &info)
	return info, body, err
}
func (t transaction) DeleteFile(module, parent, id string) error {
	if err := t.checkRemoval(module, parent, id); err != nil {
		return err
	}
	return changed(t.ExecContext(t.ctx, "DELETE FROM kp_files WHERE module=$1 AND parent=$2 AND id=$3", module, parent, id))
}
