package store

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

func (db *DB) SignCheckpoint(ctx context.Context, w io.Writer, priv ed25519.PrivateKey) error {
	if db.scope == nil || len(priv) != ed25519.PrivateKeySize {
		return errCheckpoint
	}
	chain := digest("kp-signed-v1", db.scope.tenant, db.scope.service)
	out := bufio.NewWriter(w)
	if err := db.auditDigests(ctx, func(hash string) error {
		chain = digest(chain, hash)
		_, err := fmt.Fprintln(out, hash)
		return err
	}); err != nil {
		return err
	}
	signature := ed25519.Sign(priv, []byte(chain))
	if _, err := fmt.Fprintln(out, "signature", base64.RawURLEncoding.EncodeToString(signature)); err != nil {
		return err
	}
	return out.Flush()
}

// Match the signed sequence as a subsequence so appended audit entries can
// coexist with an earlier checkpoint. The trusted verifier owns the public key.
func (db *DB) VerifySignedCheckpoint(ctx context.Context, r io.Reader, key ed25519.PublicKey) error {
	if db.scope == nil || len(key) != ed25519.PublicKeySize {
		return errCheckpoint
	}
	chain := digest("kp-signed-v1", db.scope.tenant, db.scope.service)
	scan := bufio.NewScanner(r)
	if !scan.Scan() {
		return errCheckpoint
	}
	if err := db.auditDigests(ctx, func(hash string) error {
		if scan.Text() == hash {
			chain = digest(chain, hash)
			if !scan.Scan() {
				return errCheckpoint
			}
		}
		return nil
	}); err != nil {
		return err
	}
	sig, ok := strings.CutPrefix(scan.Text(), "signature ")
	if !ok || scan.Scan() || scan.Err() != nil {
		return errCheckpoint
	}
	raw, err := base64.RawURLEncoding.DecodeString(sig)
	if err != nil || !ed25519.Verify(key, []byte(chain), raw) {
		return errCheckpoint
	}
	return nil
}

func (t transaction) History(module, id, event string, visit func(app.Event) bool) error {
	q := "SELECT event FROM kp_audit WHERE module=$1 AND id=$2"
	args := []any{module, id}
	if event != "" {
		args = append(args, event)
		q += " AND event->>'eventName'=$3"
	}
	rows, err := t.QueryContext(t.ctx, q+" ORDER BY event->>'occurredAt' DESC,event->>'eventId' DESC", args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		var e app.Event
		if err = rows.Scan(&raw); err != nil {
			return err
		}
		if err = json.Unmarshal(raw, &e); err != nil {
			return err
		}
		if !visit(e) {
			break
		}
	}
	return rows.Err()
}
