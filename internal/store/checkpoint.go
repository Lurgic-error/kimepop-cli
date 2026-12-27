package store

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

var errCheckpoint = errors.New("invalid or unmatched audit checkpoint")

// Walk one consistent statement snapshot in deterministic order. A later
// snapshot must contain the same rows in this order, possibly interleaved
// with new events. Include the indexed columns as well as the event body.
func (db *DB) auditDigests(ctx context.Context, visit func(string) error) error {
	return db.walkAudit(ctx, func(hash string, _ string) error { return visit(hash) })
}

func (db *DB) walkAudit(ctx context.Context, visit func(hash, body string) error) error {
	if db.scope == nil {
		return errCheckpoint
	}
	order := "module COLLATE BINARY,id COLLATE BINARY,event COLLATE BINARY"
	if db.postgres {
		order = `module COLLATE "C",id COLLATE "C",event::text COLLATE "C"`
	}
	rows, err := db.QueryContext(ctx, "SELECT module,id,CAST(event AS TEXT) FROM kp_audit ORDER BY "+order)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var module, id, body string
		if err := rows.Scan(&module, &id, &body); err != nil {
			return err
		}
		if err := visit(digest(module, id, body), body); err != nil {
			return err
		}
	}
	return rows.Err()
}

func digest(parts ...string) string {
	encoded, _ := json.Marshal(parts)
	return fmt.Sprintf("%x", sha256.Sum256(encoded))
}

// AuditCheckpoint requires independent, immutable custody of the output.
// Do not trust a checkpoint supplied by the database being checked.
func (db *DB) AuditCheckpoint(ctx context.Context, w io.Writer) error {
	if db.scope == nil {
		return errCheckpoint
	}
	out := bufio.NewWriter(w)
	fmt.Fprintln(out, "kp-audit-v1", digest(db.scope.tenant, db.scope.service))
	count := 0
	err := db.auditDigests(ctx, func(hash string) error {
		count++
		_, err := fmt.Fprintln(out, hash)
		return err
	})
	if err != nil {
		return err
	}
	fmt.Fprintln(out, "end", count)
	return out.Flush()
}

// VerifyCheckpoint streams the trusted file and rejects missing duplicates,
// changes to recorded rows, truncation, trailing data and scope mismatches.
func (db *DB) VerifyCheckpoint(ctx context.Context, r io.Reader) error {
	s := bufio.NewScanner(r)
	if db.scope == nil || !s.Scan() || s.Text() != "kp-audit-v1 "+digest(db.scope.tenant, db.scope.service) || !s.Scan() {
		return errCheckpoint
	}
	count := 0
	err := db.auditDigests(ctx, func(hash string) error {
		if hash == s.Text() {
			count++
			if !s.Scan() {
				return errCheckpoint
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if s.Text() != fmt.Sprint("end ", count) || s.Scan() || s.Err() != nil {
		return errCheckpoint
	}
	return nil
}
