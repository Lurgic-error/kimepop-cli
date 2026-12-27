package migration

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Check the same document expressions as store.initialize, including partial
// filters, NULL semantics and case folding. Only compiler-owned RecordSource
// names are used here. Field names, values and module are all bound parameters.
// No conflicting value or record identity is returned to the operator.
func checkUnique(ctx context.Context, tx *sql.Tx, m app.Module, source string, pg bool) error {
	for _, field := range slices.Sorted(maps.Keys(m.Fields)) {
		f := m.Fields[field]
		if f.Unique && !f.InputOnly {
			if err := checkKey(ctx, tx, m.Key, source, pg, schema.Index{Fields: map[string]schema.IndexDirection{field: 1}}); err != nil {
				return err
			}
		}
	}
	for _, idx := range m.Indexes {
		if idx.Options.Unique {
			if err := checkKey(ctx, tx, m.Key, source, pg, idx); err != nil {
				return err
			}
		}
	}
	return nil
}

func checkKey(ctx context.Context, tx *sql.Tx, module, source string, pg bool, idx schema.Index) error {
	var args []any
	bind := func(value any) string {
		args = append(args, value)
		return fmt.Sprintf("$%d", len(args))
	}
	field := func(name string) string { return "(data ->> CAST(" + bind(name) + " AS TEXT))" }
	where := []string{"module=" + bind(module)}
	for _, key := range slices.Sorted(maps.Keys(idx.Options.Partial)) {
		switch v := idx.Options.Partial[key].(type) {
		case string:
			where = append(where, field(key)+"="+bind(v))
		case bool:
			if key != "isArchived" {
				return errors.New("invalid boolean index predicate")
			}
			var value any = map[bool]int{false: 0, true: 1}[v]
			if pg {
				value = fmt.Sprint(v)
			}
			where = append(where, field(key)+"="+bind(value))
		case map[string]any:
			if pg {
				where = append(where, "jsonb_typeof(data -> CAST("+bind(key)+" AS TEXT))='string'")
			} else {
				where = append(where, "json_type(data,"+bind("$."+key)+")='text'")
			}
		default:
			return errors.New("invalid index predicate")
		}
	}
	columns := idx.Columns()
	if len(columns) == 0 {
		return errors.New("empty unique index")
	}
	keys := make([]string, 0, len(columns))
	for _, name := range columns {
		expression := field(name)
		where = append(where, expression+" IS NOT NULL")
		if idx.Options.Collation != nil {
			expression = "lower(" + expression + ")"
		}
		keys = append(keys, expression)
	}
	query := "SELECT EXISTS(SELECT 1 FROM " + source + " WHERE " + strings.Join(where, " AND ") + " GROUP BY " + strings.Join(keys, ",") + " HAVING COUNT(*)>1)"
	bounded, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	var duplicate bool
	if err := tx.QueryRowContext(bounded, query, args...).Scan(&duplicate); err != nil {
		return errors.New("cannot verify uniqueness within the review timeout")
	}
	if duplicate {
		return fmt.Errorf("duplicate values block unique index on %s (%s)", module, strings.Join(columns, ", "))
	}
	return nil
}
