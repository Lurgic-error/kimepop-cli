package migration

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5"
)

const csvHeader = "module,id,version,field,type,scope,value"
const csvLimit = 256 << 10

var errCSV = errors.New("CSV")
var csvID = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,128}$`)
var csvName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,62}$`)
var csvSecret = regexp.MustCompile(`(?i)password|credential|token|secret|authorization|privatekey|api[_-]?key|otp|passkey|recoverycodes|mfakey|deliverykey|sessioncookie`)
var csvNumber = regexp.MustCompile(`^-?(0|[1-9][0-9]*)(\.[0-9]+)?$`)

type csvBatch struct {
	template bool
	input    []byte
}

// MigrateCSVFields rechecks eligibility inside the same transaction used for
// JSON corrections. Only the explicitly populated cells may change.
func (p Project) MigrateCSVFields(ctx context.Context, target string, input []byte, template bool, approval string) (FieldPlan, error) {
	if template && approval != "" || !template && (len(input) == 0 || len(input) > csvLimit || !utf8.Valid(input) || bytes.IndexByte(input, 0) >= 0) {
		return FieldPlan{}, fmt.Errorf("%w requires a nonempty UTF-8 file up to 256 KiB or a read-only template", errCSV)
	}
	return p.migrateFields(ctx, target, []byte("[]"), approval, &csvBatch{template, input}, false)
}

// Bind rows to a project, tenant and physical database without including
// credentials or stored values in the spreadsheet.
func (p Project) csvScope(dsn, database string) (string, error) {
	var location string
	switch p.Driver {
	case "sqlite":
		if dsn == "" {
			dsn = filepath.Join(p.Root, "app.db")
		}
		if name, e := filepath.Abs(dsn); e == nil {
			location = name
		}
	case "postgres":
		if cfg, e := pgx.ParseConfig(dsn); e == nil {
			location = fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)
		}
	case "mysql":
		if cfg, e := mysql.ParseDSN(dsn); e == nil {
			location = cfg.Net + ":" + cfg.Addr
		}
	case "mongodb":
		if parsed, e := url.Parse(dsn); e == nil {
			location = parsed.Host
		}
	}
	if location == "" {
		return "", fmt.Errorf("%w database scope unavailable", errCSV)
	}
	encoded, _ := json.Marshal([]string{p.Root, p.Name, p.Driver, location, database, os.Getenv("TENANT_ID")})
	return digest(encoded), nil
}

func typedCSV(value, kind string) (any, bool) {
	if len(value) > 4096 {
		return nil, false
	}
	switch kind {
	case "boolean":
		return value == "true", value == "true" || value == "false"
	case "number", "integer":
		if !csvNumber.MatchString(value) {
			return nil, false
		}
		n, err := strconv.ParseFloat(value, 64)
		if strings.Contains(value, ".") {
			return n, err == nil && kind == "number" && len(strings.TrimPrefix(value, "-")) <= 16
		}
		return n, err == nil && math.Abs(n) <= 9007199254740991
	default:
		text := strings.TrimSpace(value)
		return value, text != "" && !strings.ContainsRune(value, '\ufeff') && !strings.ContainsAny(text[:1], "=+@-")
	}
}

func (b *csvBatch) corrections(plan *FieldPlan, m app.Module, records []legacyNumber, scope string) ([]correction, error) {
	if !csvName.MatchString(m.Key) {
		return nil, fmt.Errorf("%w requires a top-level module", errCSV)
	}
	ids := map[string]bool{}
	allowed := map[string]correction{}
	var template strings.Builder
	template.WriteString(csvHeader + "\r\n")
	var names []string
	for _, name := range slices.Sorted(maps.Keys(m.Fields)) {
		f := m.Fields[name]
		if guided(f) && f.Public() && !f.Locked() && (f.InList == nil || *f.InList) && csvName.MatchString(name) && !csvSecret.MatchString(name) {
			names = append(names, name)
		}
	}
	for _, r := range records {
		version := r.Data["version"]
		if !csvID.MatchString(r.ID) || ids[r.ID] || r.Data[m.ID] != r.ID || r.Version < 1 || r.Version >= 9007199254740991 || (version != json.Number(strconv.Itoa(r.Version)) && version != float64(r.Version)) {
			return nil, fmt.Errorf("%w requires unique public record IDs and versions", errCSV)
		}
		ids[r.ID] = true
		if r.Data["isArchived"] == true || r.Data["status"] == "archived" {
			continue
		}
		for _, name := range names {
			f := m.Fields[name]
			v, exists := r.Data[name]
			if n, ok := v.(json.Number); ok {
				v, _ = n.Float64()
			}
			if exists && f.Validate(v) == nil {
				continue
			}
			prefix := fmt.Sprintf("%s,id:%s,%d,%s,%s", m.Key, r.ID, r.Version, name, f.Type)
			key := prefix + ",row-" + digest([]byte(scope + prefix))[:24]
			allowed[key] = correction{ID: r.ID, Field: name}
			template.WriteString(key + ",\r\n")
			if len(allowed) > 1000 || template.Len() > csvLimit {
				return nil, fmt.Errorf("%w template exceeds 1,000 cells or 256 KiB. Use a reviewed offline migration", errCSV)
			}
		}
	}
	if b.template {
		plan.Template = template.String()
		plan.Cells = len(allowed)
		return nil, nil
	}
	r := csv.NewReader(bytes.NewReader(bytes.TrimPrefix(b.input, []byte{0xef, 0xbb, 0xbf})))
	r.FieldsPerRecord = 7
	if h, e := r.Read(); e != nil || strings.Join(h, ",") != csvHeader {
		return nil, fmt.Errorf("%w header must match the downloaded template", errCSV)
	}
	var fixes []correction
	for i := 2; ; i++ {
		row, e := r.Read()
		if e == io.EOF {
			break
		}
		if e != nil {
			return nil, fmt.Errorf("%w row %d must contain seven valid cells", errCSV, i)
		}
		key := strings.Join(row[:6], ",")
		c, ok := allowed[key]
		if !ok {
			return nil, fmt.Errorf("%w row %d is duplicated, protected or stale. Download a fresh template", errCSV, i)
		}
		delete(allowed, key)
		if row[6] == "" {
			continue
		}
		kind := m.Fields[c.Field].Type
		v, ok := typedCSV(row[6], kind)
		if !ok || strings.Contains(row[6], "\r") {
			return nil, fmt.Errorf("%w row %d has an invalid %s value", errCSV, i, kind)
		}
		c.Value = v
		fixes = append(fixes, c)
	}
	if len(fixes) == 0 {
		return nil, fmt.Errorf("%w needs at least one nonempty correction", errCSV)
	}
	plan.Format = "csv"
	return fixes, nil
}
