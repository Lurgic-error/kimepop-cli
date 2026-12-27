package adapters

import (
	"context"
	"database/sql"
	"encoding/json"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"math"
)

// Spatial requires PostGIS provisioned by a database administrator.
type Spatial struct {
	DB    *sql.DB
	Scope string
}

func (s Spatial) Install(ctx context.Context) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, stmt := range []string{
		"CREATE TABLE kp_shapes (owner_scope TEXT NOT NULL,record_id TEXT NOT NULL,shape geography(Geometry,4326) NOT NULL CHECK(ST_IsValid(shape::geometry)),PRIMARY KEY(owner_scope,record_id))",
		"CREATE INDEX kp_shapes_location ON kp_shapes USING GIST (shape)",
	} {
		if _, err = tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return tx.Commit()
}
func (s Spatial) Put(ctx context.Context, id, geometry string) error {
	var v any
	f := schema.Field{Type: "geometry", Required: true}
	if s.Scope == "" || id == "" || len(geometry) > 1<<20 || schema.CheckJSON([]byte(geometry)) != nil || json.Unmarshal([]byte(geometry), &v) != nil || f.Validate(v) != nil {
		return errUnsupported
	}
	_, err := s.DB.ExecContext(ctx, "INSERT INTO kp_shapes(owner_scope,record_id,shape) VALUES($1,$2,ST_GeomFromGeoJSON($3::text)::geography)", s.Scope, id, geometry)
	return err
}
func (s Spatial) Within(ctx context.Context, longitude, latitude, metres float64) ([]string, error) {
	if s.Scope == "" || !(math.Abs(longitude) <= 180 && math.Abs(latitude) <= 90 && metres >= 0 && metres <= 20040000) {
		return nil, errUnsupported
	}
	rows, err := s.DB.QueryContext(ctx, "SELECT record_id FROM kp_shapes WHERE owner_scope=$1 AND ST_DWithin(shape,ST_SetSRID(ST_MakePoint($2,$3),4326)::geography,$4) ORDER BY record_id LIMIT 1000", s.Scope, longitude, latitude, metres)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		result = append(result, id)
	}
	return result, rows.Err()
}
