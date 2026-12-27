package store

import (
	"context"
	"maps"
	"slices"
	"sync"
	"time"
)

// ReserveLogin serializes changes to each budget across replicas. Both
// identifiers are digests, and successful attempts refund only their window.
func (db *DB) ReserveLogin(ctx context.Context, network, pair string, now time.Time) (func(), error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	stamp := now.UnixMilli()
	if _, err = tx.ExecContext(ctx, "DELETE FROM kp_login_budget WHERE expires<=$1", stamp); err != nil {
		return nil, err
	}
	keys := [2]string{network, pair}
	var expires [2]int64
	allowed := true
	for i, limit := range []int{100, 10} {
		var used int
		err = tx.QueryRowContext(ctx, `INSERT INTO kp_login_budget(bucket,expires,used) VALUES ($1,$2,1)
 ON CONFLICT(bucket) DO UPDATE SET used=kp_login_budget.used+1
 RETURNING used,expires`, keys[i], now.Add(15*time.Minute).UnixMilli()).Scan(&used, &expires[i])
		if err != nil {
			return nil, err
		}
		if used > limit {
			allowed = false
			break
		}
	}
	if err = tx.Commit(); err != nil || !allowed {
		return nil, err
	}
	return sync.OnceFunc(func() {
		// A failed refund leaves a stricter limit and cannot turn a successful
		// authentication into a retry with a second session.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer cancel()
		db.ExecContext(ctx, "UPDATE kp_login_budget SET used=used-1 WHERE used>0 AND ((bucket=$1 AND expires=$2) OR (bucket=$3 AND expires=$4))", keys[0], expires[0], keys[1], expires[1])
	}), nil
}

// ReserveRequests charges all applicable limits as one unit and keeps
// identifiers out of the shared budget table. Stable lock order is required.
func (db *DB) ReserveRequests(ctx context.Context, limits map[string]int, now time.Time, window time.Duration) (bool, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	stamp := now.UnixMilli()
	if _, err = tx.ExecContext(ctx, "DELETE FROM kp_login_budget WHERE expires<=$1", stamp); err != nil {
		return false, err
	}
	for _, key := range slices.Sorted(maps.Keys(limits)) {
		var n int
		err = tx.QueryRowContext(ctx, `INSERT INTO kp_login_budget(bucket,expires,used) VALUES ($1,$2,1)
 ON CONFLICT(bucket) DO UPDATE SET used=kp_login_budget.used+1 RETURNING used`, "request."+key, now.Add(window).UnixMilli()).Scan(&n)
		if err != nil || n > limits[key] {
			return false, err
		}
	}
	return true, tx.Commit()
}
