package migration

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
)

var errProvision = errors.New("expected PostgreSQL 15+, a new private tenant schema and an unused restricted runtime role")
var tenantIdentifier = regexp.MustCompile(`^[a-z][a-z_0-9]{0,62}$`)

type tenantGrant struct{ namespace, role string }

func (p Project) newTenant(ctx context.Context, tx *sql.Tx, tenant, service string, rev revision) (tenantGrant, error) {
	name, role := os.Getenv("KIMEPOP_TENANT_SCHEMA"), os.Getenv("KIMEPOP_TENANT_ROLE")
	for _, id := range []string{name, role} {
		if !tenantIdentifier.MatchString(id) || strings.HasPrefix(id, "pg_") || id == "public" || id == "information_schema" {
			return tenantGrant{}, errProvision
		}
	}
	if p.tenantReview != nil {
		if _, err := tx.ExecContext(ctx, "SET LOCAL search_path TO pg_catalog"); err != nil {
			return tenantGrant{}, errProvision
		}
	}
	if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(495852341)"); err != nil {
		return tenantGrant{}, errProvision
	}
	var safe bool
	err := tx.QueryRowContext(ctx, `SELECT current_setting('server_version_num')::int>=150000 AND rolname<>current_user
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
        AND NOT EXISTS (SELECT FROM pg_policies WHERE r.rolname=ANY(roles))
        AND NOT EXISTS (SELECT FROM pg_database WHERE datdba=r.oid)
        AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspowner=r.oid)
        FROM pg_roles r WHERE rolname=$1`, role).Scan(&safe)
	if err != nil || !safe {
		return tenantGrant{}, errProvision
	}
	if p.tenantReview != nil {
		if err := p.reviewProvision(ctx, tx, tenant, service, rev, name, role); err != nil || p.tenantReview.preview() {
			return tenantGrant{}, err
		}
	}
	g := tenantGrant{pgx.Identifier{name}.Sanitize(), pgx.Identifier{role}.Sanitize()}
	for _, q := range []string{"CREATE SCHEMA " + g.namespace, "REVOKE ALL ON SCHEMA " + g.namespace + " FROM PUBLIC", "SET LOCAL search_path TO " + g.namespace} {
		if _, err = tx.ExecContext(ctx, q); err != nil {
			return tenantGrant{}, errProvision
		}
	}
	return g, nil
}

func existingTenant(ctx context.Context, tx *sql.Tx) (tenantGrant, map[string]bool, error) {
	var role, name string
	err := tx.QueryRowContext(ctx, `SELECT schemaname,roles[1] FROM pg_policies WHERE schemaname=current_schema() AND tablename='kp_scope' AND policyname='kp_tenant_access' AND cardinality(roles)=1`).Scan(&name, &role)
	if errors.Is(err, sql.ErrNoRows) {
		return tenantGrant{}, nil, nil
	}
	if err != nil || !tenantIdentifier.MatchString(role) || !tenantIdentifier.MatchString(name) || role == "public" {
		return tenantGrant{}, nil, errProvision
	}
	before := map[string]bool{}
	rows, err := tx.QueryContext(ctx, "SELECT relname FROM pg_class WHERE relnamespace=current_schema()::regnamespace")
	if err != nil {
		return tenantGrant{}, nil, errProvision
	}
	defer rows.Close()
	for rows.Next() {
		var object string
		if rows.Scan(&object) != nil {
			return tenantGrant{}, nil, errProvision
		}
		before[object] = true
	}
	if rows.Err() != nil {
		return tenantGrant{}, nil, errProvision
	}
	return tenantGrant{pgx.Identifier{name}.Sanitize(), pgx.Identifier{role}.Sanitize()}, before, nil
}

// Only grant access to objects created by the current migration.
func (g tenantGrant) apply(ctx context.Context, tx *sql.Tx, before map[string]bool) error {
	var tenant, service string
	if err := tx.QueryRowContext(ctx, "SELECT quote_literal(tenant),quote_literal(service) FROM kp_scope WHERE singleton=1").Scan(&tenant, &service); err != nil {
		return errProvision
	}
	scope := "tenant=" + tenant + " AND service=" + service
	bound := "EXISTS(SELECT 1 FROM " + g.namespace + ".kp_scope WHERE singleton=1 AND " + scope + ")"
	rows, err := tx.QueryContext(ctx, `SELECT relname,relkind::text,relispartition FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relkind IN ('r','p','v','m','S') ORDER BY relname`)
	if err != nil {
		return errProvision
	}
	defer rows.Close()
	statements := []string{"GRANT USAGE ON SCHEMA " + g.namespace + " TO " + g.role}
	for rows.Next() {
		var name, kind string
		var partition bool
		if rows.Scan(&name, &kind, &partition) != nil {
			return errProvision
		}
		if before[name] {
			continue
		}
		if !strings.HasPrefix(name, "kp_") {
			return errProvision
		}
		table := g.namespace + "." + pgx.Identifier{name}.Sanitize()
		switch kind {
		case "m":
			continue // Only the maintenance owner refreshes reporting snapshots.
		case "v":
			statements = append(statements, "ALTER VIEW "+table+" SET (security_invoker=true)", "GRANT SELECT ON "+table+" TO "+g.role)
			continue
		case "S":
			statements = append(statements, "GRANT USAGE ON SEQUENCE "+table+" TO "+g.role)
			continue
		}
		statements = append(statements, "ALTER TABLE "+table+" ENABLE ROW LEVEL SECURITY")
		if partition {
			continue
		}
		predicate, grants := bound, "SELECT,INSERT,UPDATE,DELETE"
		switch name {
		case "kp_scope":
			predicate, grants = scope, "SELECT"
		case "kp_migrations", "kp_migration_events":
			grants = "SELECT"
		case "kp_audit":
			grants = "SELECT,INSERT"
		}
		statements = append(statements, "CREATE POLICY kp_tenant_access ON "+table+" TO "+g.role+" USING ("+predicate+") WITH CHECK ("+predicate+")",
			"GRANT "+grants+" ON "+table+" TO "+g.role)
		if name == "kp_records" {
			for _, op := range []string{"INSERT", "UPDATE", "DELETE"} {
				condition := ""
				if op != "INSERT" {
					condition += " USING (module<>'_kp_tenant')"
				}
				if op != "DELETE" {
					condition += " WITH CHECK (module<>'_kp_tenant')"
				}
				statements = append(statements, "CREATE POLICY kp_config_"+op+" ON "+table+" AS RESTRICTIVE FOR "+op+" TO "+g.role+condition)
			}
		}
	}
	if rows.Err() != nil {
		return errProvision
	}
	for _, statement := range statements {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return errProvision
		}
	}
	return nil
}
