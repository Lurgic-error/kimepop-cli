package migration

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

type NumberRow struct {
	Status    string `json:"status"`
	ID        string `json:"id"`
	Reference string `json:"reference"`
	State     string `json:"state"`
	Action    string `json:"action"`
}
type counterChange struct {
	Pattern string `json:"pattern"`
	Next    string `json:"next"`
	value   int64
}
type NumberPlan struct {
	Database string          `json:"database"`
	Target   string          `json:"target"`
	Driver   string          `json:"driver"`
	Rows     []NumberRow     `json:"rows"`
	Counters []counterChange `json:"counters"`
	Issues   []string        `json:"issues"`
	Changes  int             `json:"changes"`
	Skipped  int             `json:"skipped"`
	Applied  int             `json:"applied"`
	Approval string          `json:"approval"`
}

func (p NumberPlan) Print(out io.Writer, applied bool) error {
	label := "Preview"
	if applied {
		label = "Applied"
	}
	fmt.Fprintln(out, label, p.Driver, strconv.Quote(p.Database), p.Target, p.Changes, "changes,", p.Skipped, "unchanged")
	for _, r := range p.Rows {
		fmt.Fprintf(out, "%q  %q  %q  %s  %s\n", r.ID, r.Reference, r.Status, r.State, r.Action)
	}
	for _, c := range p.Counters {
		fmt.Fprintf(out, "Next %q %s\n", c.Pattern, c.Next)
	}
	for _, v := range p.Issues {
		fmt.Fprintf(out, "Blocked %q\n", v)
	}
	if len(p.Issues) > 0 {
		return errors.New("resolve conflicts before applying")
	}
	if p.Approval != "" {
		fmt.Fprintln(out, "After backup and pausing writes, set KIMEPOP_MIGRATION_ACTOR and run\nkimepop-go backfill-numbers", p.Target, "--approve", p.Approval)
	}
	return nil
}

func tracksNumbers(n *schema.Numbering) bool {
	return n != nil && (n.Gapless || n.ReserveUntil != "" || n.VoidOn != "")
}

func plainSequence(f schema.Field) schema.Field {
	n := *f.Numbering
	n.Gapless, n.ReserveUntil, n.VoidOn = false, "", ""
	f.Numbering = &n
	return f
}

func historicalState(n schema.Numbering, initial, status string) string {
	switch {
	case n.VoidOn != "" && status == n.VoidOn:
		return "void"
	case status == "archived" && (n.ReserveUntil != "" || n.VoidOn != ""):
		return ""
	case n.ReserveUntil == "" || status == n.ReserveUntil:
		return "issued"
	case status == initial:
		return "reserved"
	}
	return ""
}

type legacyNumber struct {
	ID      string
	Version int
	Data    app.Record
}
type numberSeries struct{ High, Count int64 }

func numberValue(n schema.Numbering, r app.Record, ref string) (string, int64, bool) {
	var at time.Time
	if strings.Contains(n.Format, "{year}") || strings.Contains(n.Format, "{month}") || strings.Contains(n.Format, "{fiscalYear}") {
		stamp, _ := r["createdAt"].(string)
		var err error
		at, err = time.Parse(time.RFC3339Nano, stamp)
		if err != nil {
			return "", 0, false
		}
	}
	pattern, err := n.Pattern(at.UTC(), r)
	if err != nil {
		return "", 0, false
	}
	a, b, _ := strings.Cut(pattern, "{number}")
	v, err := strconv.ParseInt(strings.TrimSuffix(strings.TrimPrefix(ref, a), b), 10, 64)
	return pattern, v, err == nil && v >= max(1, n.Start) && v < math.MaxInt64 && ref == a+fmt.Sprintf("%0*d", n.Width, v)+b
}

// Check both the live tenant binding and the local revision chain. Legacy
// bootstrap projects have no migration history and must be unscoped.
func (p Project) numberScope(ctx context.Context, tx *sql.Tx, tenant, service string, m app.Module, field string) (string, error) {
	return p.inspectedScope(ctx, tx, tenant, service, m, field, false)
}

func (p Project) inspectedScope(ctx context.Context, tx *sql.Tx, tenant, service string, m app.Module, field string, review bool) (string, error) {
	var t, s string
	err := tx.QueryRowContext(ctx, "SELECT tenant,service FROM kp_scope WHERE singleton=1").Scan(&t, &s)
	if p.Enterprise {
		if err != nil || tenant == "" || service == "" || tenant != t || service != s {
			return "", errors.New("database scope mismatch")
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return "", errors.New("database scope mismatch")
	}
	query := "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='kp_migrations' AND type='table')"
	if p.Driver == "postgres" {
		query = "SELECT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname=current_schema() AND tablename='kp_migrations')"
	}
	var managed bool
	if err := tx.QueryRowContext(ctx, query).Scan(&managed); err != nil {
		return "", errors.New("cannot verify database scope")
	}
	if !managed && !p.Enterprise {
		return "", nil
	}
	root, err := os.OpenRoot(p.Root)
	if err != nil {
		return "", err
	}
	defer root.Close()
	h, err := readHistory(root)
	if err != nil {
		return "", err
	}
	var v int
	var name, owner, audience, checksum, fingerprint string
	err = tx.QueryRowContext(ctx, "SELECT version,project,tenant,service,checksum,fingerprint FROM kp_migrations ORDER BY version DESC LIMIT 1").Scan(&v, &name, &owner, &audience, &checksum, &fingerprint)
	if err != nil || v < 1 || v > len(h) || h[v-1].hash != checksum || owner != tenant || audience != service || name != p.Name {
		return "", errors.New("migration checksum, project or scope mismatch")
	}
	if field != "" {
		// Reject changes to the series definition even if every current reference
		// happens to match the new format. Only tracking options may be added.
		target := m.Key + "." + field
		applied := h[v-1].Schema.Fields[target]
		matches := false
		for _, f := range []schema.Field{m.Fields[field], plainSequence(m.Fields[field])} {
			m.Fields = map[string]schema.Field{field: f}
			signatures, err := store.FieldSignatures([]app.Module{m})
			if err != nil {
				return "", err
			}
			if applied != "" && signatures[target] == applied {
				matches = true
				break
			}
		}
		if !matches {
			return "", errors.New("sequence definition differs from the applied migration")
		}
	}
	got, err := store.Catalog(ctx, tx, p.Driver == "postgres")
	if err != nil || got != fingerprint && (!review || !p.acceptPriorWorker(ctx, tx, "check", h, v, fingerprint)) {
		return "", errors.New("database schema drift")
	}
	return checksum, nil
}

func (p Project) BackfillNumbers(ctx context.Context, target, approval string) (NumberPlan, error) {
	plan := NumberPlan{Target: target, Driver: p.Driver, Rows: []NumberRow{}, Counters: []counterChange{}, Issues: []string{}}
	module, field, _ := strings.Cut(target, ".")
	var m app.Module
	for _, mod := range p.Modules {
		if mod.Key == module {
			m = mod
		}
	}
	f := m.Fields[field]
	if !tracksNumbers(f.Numbering) || m.IAM || f.Type != "sequence" {
		return plan, errors.New("enable tracking on a sequence and regenerate first")
	}
	actor := strings.TrimSpace(os.Getenv("KIMEPOP_MIGRATION_ACTOR"))
	if approval != "" && !regexp.MustCompile(`^[A-Za-z0-9_.@-]{1,128}$`).MatchString(actor) {
		return plan, errors.New("set KIMEPOP_MIGRATION_ACTOR to the operator ID")
	}
	driver, dsn := p.Driver, os.Getenv("DATABASE_URL")
	if driver == "sqlite" && dsn == "" && !p.Enterprise {
		dsn = filepath.Join(p.Root, "app.db")
	}
	if dsn == "" {
		return plan, errors.New("set DATABASE_URL for the existing project")
	}
	switch driver {
	case "mysql", "mongodb":
		return p.documentNumbers(ctx, plan, m, field, dsn, approval, actor)
	case "postgres":
		driver = "pgx"
	case "sqlite":
		path, err := filepath.Abs(dsn)
		if _, statErr := os.Stat(path); err != nil || statErr != nil || strings.ContainsAny(dsn, "?#") || strings.HasPrefix(dsn, "file:") {
			return plan, errors.New("use an existing SQLite file")
		}
		plan.Database = filepath.Base(path)
		dsn = path + "?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)"
	default:
		return plan, errors.New("numbering requires PostgreSQL, SQLite, MySQL or MongoDB")
	}
	db, err := sql.Open(driver, dsn)
	if err != nil {
		return plan, errors.New("database unavailable")
	}
	defer db.Close()
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable, ReadOnly: approval == ""})
	if err != nil {
		return plan, errors.New("cannot open migration database")
	}
	defer tx.Rollback()
	if driver == "pgx" && approval != "" {
		if _, err = tx.ExecContext(ctx, "LOCK TABLE kp_records,kp_number_register,kp_sequences IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return plan, errors.New("cannot lock numbering tables")
		}
	}
	tenant, service := "", ""
	if p.Enterprise {
		tenant, service = os.Getenv("TENANT_ID"), os.Getenv("JWT_AUDIENCE")
	}
	revision, err := p.numberScope(ctx, tx, tenant, service, m, field)
	if err != nil {
		return plan, err
	}
	if driver == "pgx" {
		if err = tx.QueryRowContext(ctx, "SELECT current_database()||'/'||current_schema()").Scan(&plan.Database); err != nil {
			return plan, errors.New("cannot identify database")
		}
	}
	if tenant != "" {
		plan.Database += " / " + tenant
	}
	preserve, refresh, err := store.NumberMaintenance(ctx, tx, m, driver == "pgx", tenant, service)
	if err != nil {
		return plan, errors.New("inactive tenant or invalid storage")
	}
	if err = store.VerifyProjection(ctx, tx, m.Module); err != nil {
		return plan, errors.New("projection mismatch")
	}
	records, owners, counters, err := readNumbers(ctx, tx, m, field)
	if err != nil {
		return plan, errors.New("cannot read numbering data or more than 10,000 records")
	}
	pending, err := p.reviewNumbers(&plan, m, field, records, owners, counters, preserve, dsn, tenant, service, revision)
	if err != nil {
		return plan, err
	}
	if approval == "" {
		return plan, nil
	}
	if approval != plan.Approval {
		return plan, errors.New("blocked or changed since review, preview again")
	}
	for _, c := range plan.Counters {
		_, err = tx.ExecContext(ctx, `INSERT INTO kp_sequences(module,field,pattern,value) VALUES($1,$2,$3,$4) ON CONFLICT(module,field,pattern) DO UPDATE SET value=excluded.value WHERE kp_sequences.value<excluded.value`, module, field, c.Pattern, c.value)
		if err != nil {
			return plan, errors.New("cannot advance counter")
		}
	}
	for _, item := range plan.Rows {
		r, ok := pending[item.ID]
		if !ok {
			continue
		}
		if m.Storage == "relational" {
			for _, name := range m.NativeFields() {
				delete(r.Data, name)
			}
		}
		if err := writeNumber(ctx, tx, module, field, r, item, owners[item.ID] == "", actor, tenant, approval); err != nil || refresh(item.ID) != nil {
			return plan, errors.New("backfill failed, transaction rolled back")
		}
	}
	if err = tx.Commit(); err != nil {
		return plan, errors.New("commit uncertain, check status with a new preview")
	}
	plan.Applied, plan.Approval = plan.Changes, ""
	return plan, nil
}

// SQL and document-backed services use the same historical checks. Approval
// depends on the entire snapshot, including skipped rows and the live counters.
func (p Project) reviewNumbers(plan *NumberPlan, m app.Module, field string, records []legacyNumber, owners map[string]string, counters map[string]int64, preserve app.Preservation, dsn, tenant, service, revision string) (map[string]legacyNumber, error) {
	module := m.Key
	n := *m.Fields[field].Numbering
	seen := map[string]bool{}
	ids := map[string]bool{}
	groups := map[string]numberSeries{}
	pending := map[string]legacyNumber{}
	for _, r := range records {
		data := r.Data
		ref, _ := data[field].(string)
		ids[r.ID] = true
		status, _ := data["status"].(string)
		plan.Rows = append(plan.Rows, NumberRow{ID: r.ID, Reference: ref, Status: status, State: "—", Action: "Blocked"})
		item := &plan.Rows[len(plan.Rows)-1]
		block := func(msg string) { plan.Issues = append(plan.Issues, r.ID+" · "+msg) }
		meta, _ := data["metadata"].(app.Record)
		states, _ := meta["numberStates"].(app.Record)
		if r.ID == "" || data[m.ID] != r.ID || r.Version < 1 || data["version"] != json.Number(strconv.Itoa(r.Version)) || data["metadata"] != nil && meta == nil || meta["numberStates"] != nil && states == nil {
			block("Invalid identity, revision or metadata.")
			continue
		}
		pattern, v, valid := numberValue(n, data, ref)
		if !valid || seen[ref] {
			block("Missing, duplicate or malformed number.")
			continue
		}
		seen[ref] = true
		group := groups[pattern]
		group.Count++
		group.High = max(group.High, v)
		groups[pattern] = group
		registered, exists := owners[r.ID]
		if exists && registered != ref {
			block("Register ownership conflict.")
			continue
		}
		if prior, ok := states[field]; ok {
			if !exists || prior != "reserved" && prior != "issued" && prior != "void" {
				block("State and register disagree.")
				continue
			}
			item.State, item.Action = prior.(string), "Skip"
			plan.Skipped++
			continue
		}
		if preserve.Held(module, r.ID) {
			block("Record under preservation.")
			continue
		}
		initial := m.InitialStatus
		if initial == "" && len(m.Statuses) > 0 {
			initial = m.Statuses[0]
		}
		state := historicalState(n, initial, status)
		if state == "" || len(m.Statuses) > 0 && !slices.Contains(m.Statuses, status) {
			block("Review ambiguous status before backfilling.")
			continue
		}
		item.State, item.Action = state, "Register"
		pending[r.ID] = r
	}
	for id := range owners {
		if !ids[id] {
			plan.Issues = append(plan.Issues, "Register contains unmatched owners.")
			break
		}
	}
	for _, pattern := range slices.Sorted(maps.Keys(groups)) {
		g := groups[pattern]
		high := counters[pattern]
		if high < 0 || high == math.MaxInt64 || n.Gapless && (g.High-max(1, n.Start)+1 != g.Count || high > g.High) {
			plan.Issues = append(plan.Issues, "Check gaps or counter for "+pattern+".")
			continue
		}
		if g.High > high {
			plan.Counters = append(plan.Counters, counterChange{pattern, strconv.FormatInt(g.High+1, 10), g.High})
		}
	}
	if n.Gapless {
		for pattern := range counters {
			if _, ok := groups[pattern]; !ok {
				plan.Issues = append(plan.Issues, "Counter has no matching records.")
			}
		}
	}
	plan.Changes = len(pending)
	if len(pending) == 0 && len(plan.Counters) > 0 {
		plan.Issues = append(plan.Issues, "Review counter drift on registered records.")
	}
	if len(plan.Issues) == 0 && len(pending) > 0 {
		snapshot, err := json.Marshal([]any{p.Root, p.Name, dsn, tenant, service, revision, n, m.Statuses, m.InitialStatus, records, owners, counters, plan})
		if err != nil {
			return nil, err
		}
		plan.Approval = digest(snapshot)
	}
	return pending, nil
}

func readNumbers(ctx context.Context, tx *sql.Tx, m app.Module, field string) ([]legacyNumber, map[string]string, map[string]int64, error) {
	var records []legacyNumber
	owners, counters := map[string]string{}, map[string]int64{}
	scan := func(query string, read func(*sql.Rows) error, args ...any) error {
		rows, err := tx.QueryContext(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			if err := read(rows); err != nil {
				return err
			}
		}
		return rows.Err()
	}
	module := m.Key
	source, err := store.RecordSource(m.Module)
	if err != nil {
		return nil, nil, nil, err
	}
	err = scan("SELECT id,version,data FROM "+source+" WHERE module=$1 ORDER BY id LIMIT 10001", func(rows *sql.Rows) error {
		var raw []byte
		var r legacyNumber
		if err := rows.Scan(&r.ID, &r.Version, &raw); err != nil {
			return err
		}
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		if len(records) >= 10000 || dec.Decode(&r.Data) != nil {
			return errors.New("invalid record or too many rows")
		}
		records = append(records, r)
		return nil
	}, module)
	if field == "" {
		return records, nil, nil, err
	}
	if err == nil {
		err = scan("SELECT record_id,reference FROM kp_number_register WHERE module=$1 AND field=$2", func(rows *sql.Rows) error {
			var id, ref string
			if err := rows.Scan(&id, &ref); err != nil {
				return err
			}
			owners[id] = ref
			return nil
		}, module, field)
	}
	if err == nil {
		err = scan("SELECT pattern,value FROM kp_sequences WHERE module=$1 AND field=$2", func(rows *sql.Rows) error {
			var pattern string
			var v int64
			if err := rows.Scan(&pattern, &v); err != nil {
				return err
			}
			counters[pattern] = v
			return nil
		}, module, field)
	}
	return records, owners, counters, err
}

func writeNumber(ctx context.Context, tx *sql.Tx, module, field string, r legacyNumber, item NumberRow, register bool, actor, tenant, approval string) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if register {
		if _, err := tx.ExecContext(ctx, "INSERT INTO kp_number_register(module,field,reference,record_id,issued_at) VALUES($1,$2,$3,$4,$5)", module, field, item.Reference, r.ID, now); err != nil {
			return err
		}
	}
	e := markNumber(module, field, r, item, now, actor, approval)
	raw, err := json.Marshal(r.Data)
	if err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, "UPDATE kp_records SET data=$1,version=version+1 WHERE module=$2 AND id=$3 AND version=$4", string(raw), module, r.ID, r.Version)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return app.ErrConflict
	}
	raw, err = json.Marshal(e)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO kp_audit(module,id,event) VALUES($1,$2,$3)", module, r.ID, string(raw)); err != nil {
		return err
	}
	if tenant != "" {
		raw, err = json.Marshal(app.Message{SchemaVersion: 1, EventID: e.EventID, Name: e.EventName, Module: module, ID: r.ID, Version: e.Version, OccurredAt: now, TenantID: tenant})
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO kp_outbox(event_id,body) VALUES($1,$2)", e.EventID, string(raw))
	}
	return err
}

func markNumber(module, field string, r legacyNumber, item NumberRow, now, actor, approval string) app.Event {
	meta, _ := r.Data["metadata"].(app.Record)
	if meta == nil {
		meta = app.Record{}
	}
	states, _ := meta["numberStates"].(app.Record)
	if states == nil {
		states = app.Record{}
	}
	states[field] = item.State
	meta["numberStates"] = states
	operator := app.Record{"userId": actor}
	r.Data["metadata"], r.Data["lastModifiedBy"], r.Data["lastModifiedAt"], r.Data["version"] = meta, operator, now, r.Version+1
	return app.Event{Module: module, ID: r.ID, Actor: operator, EventID: rand.Text(), Version: r.Version + 1, OccurredAt: now, EventName: "NUMBER_BACKFILLED", Reason: "Number backfill", Metadata: app.Record{"field": field, "state": item.State, "approval": approval}}
}
