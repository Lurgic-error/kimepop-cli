package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
)

func InstallProcesses(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, "CREATE TABLE IF NOT EXISTS kp_processes (tenant TEXT NOT NULL,id TEXT NOT NULL,revision BIGINT NOT NULL,status TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(tenant,id))")
	return err
}

type ProcessRepository struct{ DB *DB }

func (r ProcessRepository) allowed(tenant string) bool {
	return r.DB != nil && tenant != "" && (r.DB.scope == nil || r.DB.scope.tenant == tenant)
}

var errProcess = errors.New("invalid process or tenant")

func (r ProcessRepository) Save(ctx context.Context, p *integration.Process) error {
	if p == nil || !r.allowed(p.Tenant) || p.ID == "" || len(p.History) == 0 {
		return errProcess
	}
	data, err := json.Marshal(p)
	if err != nil || len(data) > 8<<20 {
		return errProcess
	}
	var result sql.Result
	if p.Revision == 0 {
		result, err = r.DB.ExecContext(ctx, "INSERT INTO kp_processes(tenant,id,revision,status,body) VALUES($1,$2,1,$3,$4) ON CONFLICT(tenant,id) DO NOTHING", p.Tenant, p.ID, p.Status, string(data))
	} else {
		result, err = r.DB.ExecContext(ctx, "UPDATE kp_processes SET status=$1,body=$2,revision=revision+1 WHERE tenant=$3 AND id=$4 AND revision=$5", p.Status, string(data), p.Tenant, p.ID, p.Revision)
	}
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != 1 {
		return integration.ErrConflict
	}
	p.Revision++
	return nil
}
func (r ProcessRepository) Load(ctx context.Context, tenant, id string) (integration.Process, error) {
	var p integration.Process
	if !r.allowed(tenant) {
		return p, errProcess
	}
	var body string
	var rev int64
	if err := r.DB.QueryRowContext(ctx, "SELECT revision,body FROM kp_processes WHERE tenant=$1 AND id=$2", tenant, id).Scan(&rev, &body); err != nil {
		return p, err
	}
	if json.Unmarshal([]byte(body), &p) != nil || p.Tenant != tenant || p.ID != id || p.Revision+1 != rev || len(p.Steps) == 0 || p.Status == "active" && (p.Index < 0 || p.Index >= len(p.Steps)) {
		return integration.Process{}, errProcess
	}
	p.Revision = rev
	return p, nil
}
func (r ProcessRepository) Interventions(ctx context.Context, tenant string) ([]string, error) {
	if !r.allowed(tenant) {
		return nil, errProcess
	}
	rows, err := r.DB.QueryContext(ctx, "SELECT id FROM kp_processes WHERE tenant=$1 AND status='intervention' ORDER BY id LIMIT 1000", tenant)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
