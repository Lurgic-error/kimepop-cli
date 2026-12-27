package store

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"io"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Evidence binds the counts and finding fingerprints to the same ordered
// snapshot. Only fingerprints are exported. Keep the original log for review.
type evidence struct {
	Scope     string   `json:"scope"`
	Root      string   `json:"root"`
	Events    int      `json:"events"`
	Approvals int      `json:"approvals"`
	Conflicts int      `json:"conflicts"`
	Emergency int      `json:"emergency"`
	Denied    int      `json:"denied"`
	Changes   int      `json:"configurationChanges"`
	Findings  []string `json:"findings"`
	Truncated bool     `json:"truncated"`
}
type signedEvidence struct {
	Report    json.RawMessage `json:"report"`
	Signature []byte          `json:"signature"`
}

func (db *DB) evidenceSnapshot(ctx context.Context) ([]byte, error) {
	if db.scope == nil {
		return nil, errCheckpoint
	}
	report := evidence{Scope: digest("kp-evidence-v1", db.scope.tenant, db.scope.service), Findings: []string{}}
	report.Root = report.Scope
	err := db.walkAudit(ctx, func(hash, body string) error {
		report.Events++
		report.Root = digest(report.Root, hash)
		var e app.Event
		if err := json.Unmarshal([]byte(body), &e); err != nil {
			return err
		}
		switch {
		case e.Module == "auth" && e.EventName == "IAM_AUTH_ACCESS_APPROVE_GRANT":
			report.Approvals++
			actor, _ := e.Actor["userId"].(string)
			initiator, _ := e.Metadata["requestedBy"].(string)
			if actor != "" && initiator != "" && e.ID != "" && actor != initiator && actor != e.ID && initiator != e.ID {
				return nil
			}
			report.Conflicts++
		case e.Module == "auth" && e.EventName == "IAM_AUTH_ACCESS_EMERGENCY_ACCESS":
			report.Emergency++
		case e.Module == "_kp_security" && e.EventName == "AUTHORIZATION_DENIED":
			report.Denied++
			return nil
		case e.Module == tenantModule && e.EventName == "TENANT_CONFIGURED":
			report.Changes++
			return nil
		default:
			return nil
		}
		if len(report.Findings) < 1000 {
			report.Findings = append(report.Findings, hash)
		} else {
			report.Truncated = true
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return json.Marshal(report)
}

func (db *DB) ComplianceEvidence(ctx context.Context, w io.Writer, key ed25519.PrivateKey) error {
	if len(key) != ed25519.PrivateKeySize {
		return errCheckpoint
	}
	report, err := db.evidenceSnapshot(ctx)
	if err != nil {
		return err
	}
	return json.NewEncoder(w).Encode(signedEvidence{report, ed25519.Sign(key, report)})
}

// VerifyEvidence requires the same snapshot. Use VerifySignedCheckpoint
// when the verifier should allow subsequent event insertions.
func (db *DB) VerifyEvidence(ctx context.Context, r io.Reader, key ed25519.PublicKey) error {
	raw, err := io.ReadAll(io.LimitReader(r, 131073))
	var packet signedEvidence
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err != nil || len(raw) > 131072 || schema.CheckJSON(raw) != nil || d.Decode(&packet) != nil || len(key) != ed25519.PublicKeySize || !ed25519.Verify(key, packet.Report, packet.Signature) {
		return errCheckpoint
	}
	current, err := db.evidenceSnapshot(ctx)
	if err != nil || !bytes.Equal(current, packet.Report) {
		return errCheckpoint
	}
	return nil
}
