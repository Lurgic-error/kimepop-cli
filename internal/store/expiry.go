package store

import (
	"encoding/json"

	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
)

// Recheck cancellation and supersession in the business write transaction.
// A cancellation committed before this lock is always observed. A writer
// already holding the lock may finish before cancellation takes effect.
func (t transaction) LiveExpiry(id, scope, record string, revision int, stamp string) bool {
	query := "SELECT body FROM kp_job_queue WHERE tenant='workflow-checks'"
	if t.postgres {
		query += " FOR UPDATE"
	}
	var raw string
	var entries jobs.Snapshot
	return t.QueryRowContext(t.ctx, query).Scan(&raw) == nil && len(raw) <= 32<<20 &&
		json.Unmarshal([]byte(raw), &entries) == nil && entries[id].AllowsExpiry(id, scope, record, revision, stamp)
}
