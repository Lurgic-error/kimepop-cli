package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
)

// DeadlineQueueDDL is shared by the worker's explicit installation and
// managed migrations. Ordinary API startup never installs a queue.
const DeadlineQueueDDL = "CREATE TABLE IF NOT EXISTS kp_job_queue (tenant TEXT PRIMARY KEY, revision BIGINT NOT NULL, body TEXT NOT NULL)"

// InstallJobs is explicit and never runs during normal service startup.
func InstallJobs(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, DeadlineQueueDDL)
	return err
}

type JobRepository struct{ DB *DB }

func (r JobRepository) Load(ctx context.Context, tenant string) (jobs.Snapshot, int64, error) {
	if r.DB == nil || r.DB.scope != nil && r.DB.scope.tenant != tenant {
		return nil, 0, errors.New("queue scope mismatch")
	}
	state := jobs.Snapshot{}
	var rev int64
	var data string
	err := r.DB.QueryRowContext(ctx, "SELECT revision,body FROM kp_job_queue WHERE tenant=$1", tenant).Scan(&rev, &data)
	if errors.Is(err, sql.ErrNoRows) {
		return state, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	if rev <= 0 || json.Unmarshal([]byte(data), &state) != nil || state == nil {
		return nil, 0, errors.New("invalid queue state")
	}
	return state, rev, nil
}
func (r JobRepository) Commit(ctx context.Context, tenant string, rev int64, state jobs.Snapshot) (bool, error) {
	if r.DB == nil || r.DB.scope != nil && r.DB.scope.tenant != tenant {
		return false, errors.New("queue scope mismatch")
	}
	raw, err := json.Marshal(state)
	if err != nil {
		return false, err
	}
	if len(raw) > 32<<20 {
		return false, errors.New("queue snapshot limit reached")
	}
	var res sql.Result
	if rev == 0 {
		res, err = r.DB.ExecContext(ctx, "INSERT INTO kp_job_queue (tenant,revision,body) VALUES ($1,1,$2) ON CONFLICT (tenant) DO NOTHING", tenant, string(raw))
	} else {
		res, err = r.DB.ExecContext(ctx, "UPDATE kp_job_queue SET revision=revision+1,body=$1 WHERE tenant=$2 AND revision=$3", string(raw), tenant, rev)
	}
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// DeadlineStatus is a read-only view of a dedicated service queue.
// Missing installation is distinct from a failed database read.
func (db *DB) DeadlineStatus(ctx context.Context, id string) (jobs.State, bool, error) {
	if db == nil || db.scope != nil {
		return jobs.State{}, false, errors.New("dedicated deadline store required")
	}
	q := "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='kp_job_queue')"
	if db.postgres {
		q = "SELECT to_regclass('kp_job_queue') IS NOT NULL"
	}
	var installed bool
	if err := db.QueryRowContext(ctx, q).Scan(&installed); err != nil || !installed {
		return jobs.State{}, false, err
	}
	all, _, err := (JobRepository{DB: db}).Load(ctx, "workflow-checks")
	job, ok := all[id]
	job.Token = ""
	return job, ok, err
}
