package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Lease.Fence must travel with writes. The recipient must atomically reject
// tokens older than the greatest one accepted for that tenant and resource.
type Lease struct {
	Tenant, Resource, Owner string
	Fence                   int64
}

var ErrLease = errors.New("lease unavailable")

func InstallLeases(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, "CREATE TABLE IF NOT EXISTS kp_leases(tenant TEXT NOT NULL,resource TEXT NOT NULL,owner TEXT NOT NULL,fence BIGINT NOT NULL,until_ms BIGINT NOT NULL,PRIMARY KEY(tenant,resource))")
	return err
}
func (db *DB) Acquire(ctx context.Context, tenant, resource, owner string, ttl time.Duration) (Lease, error) {
	if tenant == "" || db.scope != nil && db.scope.tenant != tenant || resource == "" || owner == "" || ttl < time.Second || ttl > 24*time.Hour {
		return Lease{}, ErrLease
	}
	now := "CAST(unixepoch('subsec')*1000 AS INTEGER)"
	if db.postgres {
		now = "CAST(extract(epoch from clock_timestamp())*1000 AS BIGINT)"
	}
	row := db.QueryRowContext(ctx, `INSERT INTO kp_leases(tenant,resource,owner,fence,until_ms)
 VALUES ($1,$2,$3,1,`+now+`+$4)
 ON CONFLICT(tenant,resource) DO UPDATE SET owner=excluded.owner,
 fence=kp_leases.fence+1,until_ms=`+now+`+$4 WHERE kp_leases.until_ms<=`+now+` RETURNING fence`, tenant, resource, owner, ttl.Milliseconds())
	l := Lease{Tenant: tenant, Resource: resource, Owner: owner}
	if err := row.Scan(&l.Fence); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Lease{}, ErrLease
		}
		return Lease{}, err
	}
	return l, nil
}
func (db *DB) Release(ctx context.Context, l Lease) error {
	if db.scope != nil && db.scope.tenant != l.Tenant {
		return ErrLease
	}
	result, err := db.ExecContext(ctx, "UPDATE kp_leases SET until_ms=0 WHERE tenant=$1 AND resource=$2 AND owner=$3 AND fence=$4 AND until_ms>0", l.Tenant, l.Resource, l.Owner, l.Fence)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrLease
	}
	return nil
}
