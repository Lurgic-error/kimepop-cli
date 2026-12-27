package migration

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"regexp"
	"slices"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

var errMaintenanceChanged = errors.New("maintenance target changed, review the current database before applying")
var errMaintenanceReview = errors.New("maintenance review requires a matching SQLite or PostgreSQL revision and target")

type maintenanceReview struct {
	Operation     string            `json:"operation"`
	Target        string            `json:"target,omitempty"`
	Count         int               `json:"count"`
	Existing      int               `json:"existing"`
	Batch         int               `json:"batch,omitempty"`
	Tables        []string          `json:"tables,omitempty"`
	Approval      string            `json:"approval,omitempty"`
	Committed     bool              `json:"committed"`
	DatabaseBytes int64             `json:"databaseBytes,omitempty"`
	Plans         []maintenancePlan `json:"plans,omitempty"`
	Repairs       []string          `json:"repairs,omitempty"`
	Backfills     []string          `json:"backfills,omitempty"`
	Pending       bool              `json:"pending"`
	confirm       string
	scope         []any
}

type maintenancePlan struct {
	Module     string   `json:"module"`
	Lookup     string   `json:"lookup"`
	Candidates []string `json:"candidates,omitempty"`
}

// ReviewMaintenance shares the legacy implementation and its database transaction.
// A review never executes a write, even when a required table is missing.
func (p Project) ReviewMaintenance(ctx context.Context, args []string, approval string, out io.Writer) error {
	if (p.Driver != "sqlite" && p.Driver != "postgres") || len(args) == 0 || (approval != "" && !regexp.MustCompile("^[a-f0-9]{64}$").MatchString(approval)) {
		return errMaintenanceReview
	}
	review := &maintenanceReview{Operation: args[0], confirm: approval}
	switch args[0] {
	case "maintain", "inspect":
		if len(args) != 1 || args[0] == "inspect" && approval != "" {
			return errMaintenanceReview
		}
	case "repair", "backfill":
		if len(args) != 2 || args[1] == "" {
			return errMaintenanceReview
		}
		review.Target = args[1]
	default:
		return errMaintenanceReview
	}
	p.maintenance = review
	if err := p.Run(ctx, args, false, io.Discard); err != nil {
		return err
	}
	if len(review.scope) == 0 {
		return errMaintenanceReview
	}
	review.Committed = approval != ""
	return json.NewEncoder(out).Encode(review)
}

func (r *maintenanceReview) preview() bool { return r != nil && r.confirm == "" }

func (r *maintenanceReview) authorize(state any) (bool, error) {
	encoded, err := json.Marshal([]any{"reviewed-database-work-v1", r.scope, r.Operation, r.Target, r.Count, r.Existing, r.Batch, r.Tables, state})
	if err != nil {
		return false, errMaintenanceReview
	}
	code := digest(encoded)
	if !r.preview() {
		if r.confirm != code || (r.Count == 0 && r.Existing == 0) {
			return false, errMaintenanceChanged
		}
		return true, nil
	}
	if r.Count > 0 || r.Existing > 0 {
		r.Approval = code
	}
	return false, nil
}

func documentScalar(m app.Module, f schema.Field) bool {
	return !m.IAM && m.ExistingTable == nil && (m.Storage == "" || m.Storage == "document") && f.Public() && !f.ManagedFile() && !f.Structured() && !f.Array && f.Validator == "" && f.Computed == nil && f.Numbering == nil
}

func eligibleBatch(m app.Module, f schema.Field, repair bool) bool {
	if !documentScalar(m, f) {
		return false
	}
	if repair {
		return f.Checked() && !f.Required && !f.Locked() && f.OnDelete == "unlink" && len(f.Copy) == 0 && len(m.Calculations) == 0 && len(m.Validators) == 0 && len(f.RequiredWhen) == 0
	}
	return f.Type != "ref" && !f.Unique && f.Default != nil && f.Validate(f.Default) == nil
}

func (p Project) prepareMaintenance(ctx context.Context, tx *sql.Tx, h []revision, history []string, tenant, service string) error {
	r := p.maintenance
	target, err := p.databaseIdentity(ctx, tx)
	if err != nil {
		return errMaintenanceReview
	}
	applied := len(history)
	last := h[len(h)-1]
	r.scope = []any{p.Name, p.Driver, p.Enterprise, target, tenant, service, history, last.hash}
	r.Pending = applied < len(h)
	if r.Operation != "inspect" {
		return nil
	}
	if applied == 0 || len(h) > applied+1 {
		return errors.New("apply pending revisions in order before inspection")
	}
	for _, m := range p.Modules {
		if m.IAM {
			continue
		}
		if !r.Pending && m.Storage == "hybrid" {
			r.Repairs = append(r.Repairs, m.Key)
		}
		for _, key := range slices.Sorted(maps.Keys(m.Fields)) {
			field := m.Fields[key]
			id := m.Key + "." + key
			if r.Pending {
				before := h[applied-1].Schema.Fields[id]
				if (before == "" || before == last.Schema.Require[id]) && eligibleBatch(m, field, false) {
					r.Backfills = append(r.Backfills, id)
				}
			} else if eligibleBatch(m, field, true) {
				r.Repairs = append(r.Repairs, id)
			}
		}
	}
	return nil
}

// Digest both sides of a projection in stable primary-key order. No raw
// value, private key or query text belongs in a browser preview.
func projectionSnapshot(ctx context.Context, tx *sql.Tx, source string) (int, []byte, error) {
	rows, err := tx.QueryContext(ctx, "SELECT * FROM "+source+" ORDER BY id")
	if err != nil {
		return 0, nil, errMaintenanceReview
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return 0, nil, errMaintenanceReview
	}
	values := make([]any, len(cols))
	dest := make([]any, len(cols))
	for i := range values {
		dest[i] = &values[i]
	}
	hash := sha256.New()
	enc := json.NewEncoder(hash)
	count := 0
	for rows.Next() {
		if rows.Scan(dest...) != nil || enc.Encode(values) != nil {
			return 0, nil, errMaintenanceReview
		}
		count++
	}
	if rows.Err() != nil || rows.Close() != nil {
		return 0, nil, errMaintenanceReview
	}
	return count, hash.Sum(nil), nil
}

func (p Project) reviewProjection(ctx context.Context, tx *sql.Tx, suffix string) (bool, error) {
	if p.Driver == "postgres" && !p.maintenance.preview() {
		if _, err := tx.ExecContext(ctx, "LOCK TABLE kp_entity_"+suffix+" IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return false, errMaintenanceReview
		}
	}
	rows, source, err := projectionSnapshot(ctx, tx, "kp_view_"+suffix)
	if err != nil {
		return false, err
	}
	existing, destination, err := projectionSnapshot(ctx, tx, "kp_entity_"+suffix)
	if err != nil {
		return false, err
	}
	p.maintenance.Count = rows
	p.maintenance.Existing = existing
	return p.maintenance.authorize([]any{source, destination})
}

func (p Project) reviewStatistics() (bool, error) {
	r := p.maintenance
	r.Tables = []string{"kp_records"}
	for _, m := range p.Modules {
		if m.Storage != "relational" {
			continue
		}
		if err := m.ValidateStorage(); err != nil {
			return false, err
		}
		suffix := strings.ToLower(strings.ReplaceAll(m.Key, "/", "_"))
		r.Tables = append(r.Tables, "kp_native_"+suffix)
		if m.MaterializedSummary {
			r.Tables = append(r.Tables, "kp_summary_"+suffix)
		}
	}
	r.Count = len(r.Tables)
	return r.authorize(nil)
}

func (p Project) databaseIdentity(ctx context.Context, tx *sql.Tx) (string, error) {
	query := "SELECT file FROM pragma_database_list WHERE name='main'"
	if p.Driver == "postgres" {
		query = "SELECT json_build_array(current_database(), current_schema(), inet_server_addr(), inet_server_port())::text"
	}
	var target string
	if tx.QueryRowContext(ctx, query).Scan(&target) != nil || target == "" {
		return "", errMaintenanceReview
	}
	return target, nil
}
