package migration

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"hash"
	"io"
	"os"
	"regexp"
	"strings"
)

var errTenantReviewChanged = errors.New("tenant operation changed. Review the current operation before writing")
var tenantApproval = regexp.MustCompile("^[0-9a-f]{64}$")
var reviewPurpose = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9_./:-]{0,127}$")

// Only counts and a local review code leave this process. The approved
// request repeats its scan inside the transaction used for the actual transfer.
type tenantReview struct {
	Action      string `json:"action"`
	Status      string `json:"status"`
	Version     int    `json:"version"`
	Checksum    string `json:"checksum"`
	Tables      int    `json:"tables"`
	Rows        int    `json:"rows"`
	Records     int    `json:"records"`
	Files       int    `json:"files"`
	Audits      int    `json:"audits"`
	Outbox      int    `json:"outbox"`
	SHA256      string `json:"sha256,omitempty"`
	Bytes       int64  `json:"bytes,omitempty"`
	Approval    string `json:"approval,omitempty"`
	Schema      string `json:"schema,omitempty"`
	Role        string `json:"role,omitempty"`
	Modules     int    `json:"modules,omitempty"`
	roleID      int64
	purpose     string
	expected    string
	fingerprint hash.Hash
}

// ReviewTenant uses the regular schema, scope and migration checks, but
// suppresses their human-readable output. The older direct commands remain
// available to operators outside the console.
func (p Project) ReviewTenant(ctx context.Context, action, approval string, out io.Writer) error {
	if !p.Enterprise || (p.Driver != "sqlite" && p.Driver != "postgres") || approval != "" && !tenantApproval.MatchString(approval) {
		return errTransfer
	}
	if action != "tenant-export" && action != "tenant-import" && !(action == "tenant-provision" && p.Driver == "postgres") {
		return errTransfer
	}
	purpose := os.Getenv("SERVICE_PURPOSE")
	if !reviewPurpose.MatchString(purpose) {
		return errors.New("set SERVICE_PURPOSE for the exact enterprise service before reviewing a tenant operation")
	}
	p.tenantReview = &tenantReview{Action: action, purpose: purpose, expected: approval, fingerprint: sha256.New()}
	if err := p.Run(ctx, []string{action}, false, io.Discard); err != nil {
		return err
	}
	if p.tenantReview.Status == "" {
		return errTransfer
	}
	if action == "tenant-provision" {
		r := p.tenantReview
		report := map[string]any{"action": r.Action, "status": r.Status, "version": r.Version, "checksum": r.Checksum,
			"schema": r.Schema, "role": r.Role, "modules": r.Modules}
		if r.preview() {
			report["approval"] = r.Approval
		}
		return json.NewEncoder(out).Encode(report)
	}
	return json.NewEncoder(out).Encode(p.tenantReview)
}

func (r *tenantReview) preview() bool { return r.expected == "" }

// The reviewed path can only allocate an offline namespace. The operator
// selects a separate, existing role with no login, members or object grants.
// Neither preview nor commitment can activate an account or switch traffic.
func (p Project) reviewProvision(ctx context.Context, tx *sql.Tx, tenant, service string, rev revision, name, role string) error {
	r := p.tenantReview
	r.Schema, r.Role, r.Modules = name, role, len(p.Modules)
	var target string
	const check = `SELECT r.oid::bigint, json_build_array(current_database(),d.oid,inet_server_addr(),inet_server_port(),
		current_user,current_user::regrole::oid,pg_postmaster_start_time())::text
		FROM pg_roles r JOIN pg_database d ON d.datname=current_database()
		WHERE rolname=$1 AND NOT rolcanlogin AND NOT EXISTS(SELECT FROM pg_namespace WHERE nspname=$2)
		AND has_database_privilege(current_user,current_database(),'CREATE')
		AND NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid=r.oid OR member=r.oid)
		AND NOT EXISTS(SELECT FROM pg_shdepend WHERE refclassid='pg_authid'::regclass AND refobjid=r.oid)
		AND NOT EXISTS(SELECT FROM pg_event_trigger WHERE evtenabled<>'D')
		AND NOT EXISTS(SELECT FROM pg_default_acl a,aclexplode(a.defaclacl) entry
			WHERE a.defaclrole=current_user::regrole::oid AND a.defaclnamespace=0 AND entry.grantee<>a.defaclrole)`
	if tx.QueryRowContext(ctx, check, role, name).Scan(&r.roleID, &target) != nil {
		return errProvision
	}
	return p.confirmTenant(rev, []any{target, tenant, service, r.roleID})
}

// Verify the role is still the approved principal and all new tables have
// their row policies enabled before recording and committing the allocation.
func (r *tenantReview) provisioned(ctx context.Context, tx *sql.Tx) bool {
	const check = `SELECT NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
		AND NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid=r.oid OR member=r.oid)
		AND NOT EXISTS(SELECT FROM pg_class c WHERE c.relnamespace=n.oid AND c.relkind IN ('r','p') AND NOT c.relrowsecurity)
		AND NOT EXISTS(SELECT FROM aclexplode(n.nspacl) a WHERE a.grantee NOT IN (r.oid,n.nspowner))
		AND NOT EXISTS(SELECT FROM pg_class c,aclexplode(c.relacl) a WHERE c.relnamespace=n.oid AND a.grantee NOT IN (r.oid,c.relowner))
		AND EXISTS(SELECT FROM pg_policies WHERE schemaname=n.nspname AND tablename='kp_scope'
			AND policyname='kp_tenant_access' AND r.rolname=ANY(roles))
		FROM pg_roles r JOIN pg_namespace n ON n.nspname=$2 WHERE r.rolname=$1 AND r.oid::bigint=$3`
	var ok bool
	return tx.QueryRowContext(ctx, check, r.Role, r.Schema, r.roleID).Scan(&ok) == nil && ok
}

func (r *tenantReview) observe(label string, raw []byte) error {
	// Match the archive's authenticated frame limit. A conservative allowance
	// leaves space for the envelope without encrypting data during preview.
	if len(raw) > maxFrame-32 {
		return errTransfer
	}
	if len(raw) > 0 {
		r.Rows++
		table, _, _ := strings.Cut(label, "(")
		switch table {
		case "kp_records":
			r.Records++
		case "kp_files":
			r.Files++
		case "kp_audit":
			r.Audits++
		case "kp_outbox":
			r.Outbox++
		}
	}
	return json.NewEncoder(r.fingerprint).Encode([]string{label, digest(raw)})
}

func (p Project) reviewExport(ctx context.Context, tx *sql.Tx, history []string, tenant, service string, rev revision) error {
	r := p.tenantReview
	path := os.Getenv("KIMEPOP_TRANSFER_PATH")
	key, err := base64.StdEncoding.DecodeString(os.Getenv("KIMEPOP_TRANSFER_KEY"))
	defer clear(key)
	if path == "" || err != nil || len(key) != 32 {
		return errTransfer
	}
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		return errTransfer
	}
	var owner, audience string
	if tx.QueryRowContext(ctx, "SELECT tenant,service FROM kp_scope WHERE singleton=1").Scan(&owner, &audience) != nil || owner != tenant || audience != service {
		return errTransfer
	}
	if p.checkRecords(ctx, tx) != nil {
		return errTransfer
	}
	pg := p.Driver == "postgres"
	tables, err := transferTables(ctx, tx, pg)
	if err != nil {
		return errTransfer
	}
	r.Tables = len(tables)
	scan := &archive{review: r}
	for _, name := range tables {
		if err := scan.table(ctx, tx, name, false, pg); err != nil {
			return errTransfer
		}
	}
	return p.confirmTransfer(ctx, tx, history, tenant, service, tables, rev)
}

// Read authenticated rows without inserting them or advancing sequences. A
// second pass on the same file descriptor compares every byte before commit.
func (p Project) reviewImport(ctx context.Context, tx *sql.Tx, history []string, tenant, service string, tables []string, rev revision, a *archive, sum hash.Hash) error {
	r := p.tenantReview
	r.Tables = len(tables)
	a.review = r
	for _, table := range tables {
		if err := a.table(ctx, tx, table, true, p.Driver == "postgres"); err != nil {
			return errTransfer
		}
	}
	if end, err := a.frame("end", nil, true); err != nil || len(end) != 0 {
		return errTransfer
	}
	var b [1]byte
	if _, err := a.file.Read(b[:]); err != io.EOF {
		return errTransfer
	}
	info, err := a.file.Stat()
	if err != nil {
		return errTransfer
	}
	r.SHA256 = hex.EncodeToString(sum.Sum(nil))
	r.Bytes = info.Size()
	var used bool
	if tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM kp_migration_events WHERE operation='tenant-import')").Scan(&used) != nil || used {
		return errTransfer
	}
	return p.confirmTransfer(ctx, tx, history, tenant, service, tables, rev)
}

func (p Project) confirmTransfer(ctx context.Context, tx *sql.Tx, history []string, tenant, service string, tables []string, rev revision) error {
	var target string
	query := "SELECT file FROM pragma_database_list WHERE name='main'"
	if p.Driver == "postgres" {
		query = "SELECT json_build_array(current_database(),current_schema(),current_schema()::regnamespace::oid,inet_server_addr(),inet_server_port(),current_user)::text"
	}
	if tx.QueryRowContext(ctx, query).Scan(&target) != nil || target == "" {
		return errTransfer
	}
	var events int64
	if tx.QueryRowContext(ctx, "SELECT count(*) FROM kp_migration_events").Scan(&events) != nil {
		return errTransfer
	}
	return p.confirmTenant(rev, []any{target, tenant, service, history, tables, events,
		os.Getenv("KIMEPOP_TRANSFER_PATH"), digest([]byte(os.Getenv("KIMEPOP_TRANSFER_KEY"))), p.tenantReview.fingerprint.Sum(nil)})
}

func (p Project) confirmTenant(rev revision, scope any) error {
	r := p.tenantReview
	r.Version = rev.Version
	r.Checksum = rev.hash
	raw, err := json.Marshal([]any{"kimepop-tenant-review-v1", p.Name, p.Driver, r.purpose, r, scope})
	if err != nil {
		return errTransfer
	}
	code := digest(raw)
	if r.preview() {
		r.Status = "preview"
		r.Approval = code
		return nil
	}
	if code != r.expected {
		return errTenantReviewChanged
	}
	r.Status = "complete"
	return nil
}
