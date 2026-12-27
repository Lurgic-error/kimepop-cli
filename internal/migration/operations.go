package migration

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func (p Project) operations(ctx context.Context, tx *sql.Tx, args []string, out io.Writer) error {
	pg := p.Driver == "postgres"
	switch args[0] {
	case "receipts", "prune-receipts":
		now := time.Now().Unix()
		if args[0] == "prune-receipts" {
			result, err := tx.ExecContext(ctx, "DELETE FROM kp_receipts WHERE expires<=$1", now)
			if err != nil {
				return errors.New("receipt cleanup unavailable")
			}
			count, err := result.RowsAffected()
			if err != nil {
				return err
			}
			if err = tx.Commit(); err != nil {
				return err
			}
			fmt.Fprintln(out, "pruned", count)
			return nil
		}
		var active, expired int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FILTER (WHERE expires>$1),count(*) FILTER (WHERE expires<=$1) FROM kp_receipts", now).Scan(&active, &expired); err != nil {
			return errors.New("receipt report unavailable")
		}
		fmt.Fprintln(out, "active", active, "expired", expired)
		return nil
	case "repair":
		for _, m := range p.Modules {
			if m.Key != args[1] || m.Storage != "hybrid" {
				continue
			}
			if err := m.ValidateStorage(); err != nil {
				return err
			}
			suffix := strings.ToLower(strings.ReplaceAll(m.Key, "/", "_"))
			if p.maintenance != nil {
				if approved, err := p.reviewProjection(ctx, tx, suffix); err != nil || !approved {
					return err
				}
			}
			if pg {
				if _, err := tx.ExecContext(ctx, "LOCK TABLE kp_records IN SHARE MODE"); err != nil {
					return err
				}
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM kp_entity_"+suffix); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO kp_entity_"+suffix+" SELECT * FROM kp_view_"+suffix); err != nil {
				return err
			}
			if err := store.VerifyProjection(ctx, tx, m.Module); err != nil {
				return err
			}
			return tx.Commit()
		}
		return errors.New("repair requires a hybrid module")
	case "maintain":
		if p.maintenance != nil {
			if approved, err := p.reviewStatistics(); err != nil || !approved {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "ANALYZE kp_records"); err != nil {
			return err
		}
		for _, m := range p.Modules {
			if m.Storage != "relational" {
				continue
			}
			if err := m.ValidateStorage(); err != nil {
				return err
			}
			suffix := strings.ToLower(strings.ReplaceAll(m.Key, "/", "_"))
			if _, err := tx.ExecContext(ctx, "ANALYZE kp_native_"+suffix); err != nil {
				return err
			}
			if m.MaterializedSummary {
				if _, err := tx.ExecContext(ctx, "REFRESH MATERIALIZED VIEW kp_summary_"+suffix); err != nil {
					return err
				}
			}
		}
		return tx.Commit()
	}
	size := "SELECT page_count*page_size FROM pragma_page_count,pragma_page_size"
	prefix := "EXPLAIN QUERY PLAN "
	if pg {
		size = "SELECT pg_database_size(current_database())"
		prefix = "EXPLAIN "
	}
	var bytes int64
	if err := tx.QueryRowContext(ctx, size).Scan(&bytes); err != nil {
		return err
	}
	fmt.Fprintln(out, "databaseBytes", bytes)
	if p.maintenance != nil {
		p.maintenance.DatabaseBytes = bytes
	}
	for _, m := range p.Modules {
		plan := maintenancePlan{Module: m.Key, Lookup: "other"}
		source, err := store.RecordSource(m.Module)
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, prefix+"SELECT id FROM "+source+" WHERE module=$1 AND id=$2", m.Key, "example")
		if err != nil {
			return err
		}
		for rows.Next() {
			var line string
			if pg {
				err = rows.Scan(&line)
			} else {
				var a, b, c int
				err = rows.Scan(&a, &b, &c, &line)
			}
			if err != nil {
				rows.Close()
				return err
			}
			fmt.Fprintln(out, "plan", m.Key, line)
			if strings.Contains(line, "Seq Scan") || strings.HasPrefix(line, "SCAN ") {
				plan.Lookup = "scan"
			} else if plan.Lookup != "scan" && (strings.Contains(line, "Index") || strings.HasPrefix(line, "SEARCH ")) {
				plan.Lookup = "index"
			}
		}
		if err = rows.Err(); err != nil {
			return err
		}
		rows.Close()
		for _, key := range slices.Sorted(maps.Keys(m.Fields)) {
			f := m.Fields[key]
			covered := f.Index || f.Unique || f.Searchable || f.Type == "ref" || slices.Contains(m.Display, key)
			for _, idx := range m.Indexes {
				cols := idx.Columns()
				if len(cols) > 0 && cols[0] == key {
					covered = true
				}
			}
			if !covered && f.ListFilter() {
				fmt.Fprintln(out, "recommend index", m.Key+"."+key, "if frequently filtered")
				if p.maintenance != nil && !m.IAM && f.Public() {
					plan.Candidates = append(plan.Candidates, key)
				}
			}
		}
		if p.maintenance != nil && !m.IAM {
			p.maintenance.Plans = append(p.maintenance.Plans, plan)
		}
	}
	return nil
}

// Report only the field. Orphan detection must not reveal identifiers.
func (p Project) checkLinks(ctx context.Context, tx *sql.Tx, m app.Module) error {
	source, err := store.RecordSource(m.Module)
	if err != nil {
		return err
	}
	for key, f := range m.Fields {
		if !f.Checked() || f.OnDelete == "allow" {
			continue
		}
		val := "(r.data ->> CAST($2 AS TEXT))"
		expand := ""
		if f.Array {
			if p.Driver == "postgres" {
				expand = " CROSS JOIN LATERAL jsonb_array_elements_text(NULLIF(r.data -> CAST($2 AS TEXT),'null'::jsonb)) AS edge(value)"
			} else {
				// First occurrence of each bound name defines SQLite parameter order.
				expand = " CROSS JOIN json_each(r.data -> $2) AS edge"
			}
			val = "edge.value"
		}
		q := "SELECT EXISTS(SELECT 1 FROM (SELECT data FROM " + source + " WHERE module=$1) r" + expand + " WHERE " + val + " IS NOT NULL AND NOT EXISTS(SELECT 1 FROM kp_records target WHERE target.module=$3 AND target.id=" + val + "))"
		var missing bool
		if err := tx.QueryRowContext(ctx, q, m.Key, key, f.To).Scan(&missing); err != nil {
			return fmt.Errorf("cannot verify %s.%s links", m.Key, key)
		}
		if missing {
			return fmt.Errorf("orphan reference in %s.%s", m.Key, key)
		}
	}
	return nil
}
