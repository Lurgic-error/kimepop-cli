package migration

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/addons/adapters"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type correction struct {
	ID        string `json:"id"`
	From      string `json:"from"`
	Field     string `json:"field"`
	Value     any    `json:"value"`
	Match     any    `json:"match,omitempty"`
	Transform string `json:"transform,omitempty"`
}

// An omitted id means a bulk rule. Reject ambiguous input before
// decoding into a zero-valued string could turn a single edit into a bulk job.
func (c *correction) UnmarshalJSON(data []byte) error {
	invalid := errors.New("expected a named field and a value or source, with a nonempty id for a record correction")
	d := json.NewDecoder(bytes.NewReader(data))
	if tok, err := d.Token(); err != nil || tok != json.Delim('{') {
		return invalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := d.Token()
		name, ok := key.(string)
		if err != nil || !ok || seen[name] {
			return invalid
		}
		seen[name] = true
		switch name {
		case "id", "from", "field", "transform":
			var text string
			if d.Decode(&text) != nil || strings.TrimSpace(text) == "" {
				return invalid
			}
			switch name {
			case "id":
				c.ID = text
			case "from":
				c.From = text
			case "field":
				c.Field = text
			case "transform":
				c.Transform = text
			}
		case "match":
			if d.Decode(&c.Match) != nil || c.Match == nil {
				return invalid
			}
		case "value":
			if d.Decode(&c.Value) != nil || c.Value == nil {
				return invalid
			}
		default:
			return invalid
		}
	}
	if _, err := d.Token(); err != nil || !seen["field"] {
		return invalid
	}
	switch {
	case seen["transform"]:
		if len(seen) != 2 || c.Transform != "trim" {
			return invalid
		}
	case seen["match"], seen["id"]:
		if len(seen) != 3 || !seen["value"] {
			return invalid
		}
	case len(seen) != 2 || seen["from"] == seen["value"]:
		return invalid
	}
	return nil
}

func (c correction) replaces() bool { return c.Match != nil || c.Transform != "" }
func (c correction) validBulk(f schema.Field) bool {
	if !guided(f) {
		return false
	}
	if !c.replaces() {
		return (c.From == "") == (c.Value != nil)
	}
	if f.Locked() {
		return false
	}
	if c.Transform == "trim" {
		return f.Type == "string" || f.Type == "text"
	}
	if c.Value == nil || f.Validate(c.Value) != nil {
		return false
	}
	switch c.Match.(type) {
	case string:
		return f.Type == "string" || f.Type == "text" || f.Type == "enum"
	case bool:
		return f.Type == "boolean"
	case float64:
		return f.Type == "integer" || f.Type == "number"
	}
	return false
}
func (c correction) replacement(v any) (any, string) {
	if c.Transform == "trim" {
		if text, ok := v.(string); ok {
			if trimmed := strings.Trim(text, " \t\r\n"); trimmed != text {
				return trimmed, "Trim"
			}
		}
	} else if c.Match != nil && c.Match == v && c.Value != v {
		return c.Value, "Replace"
	}
	return nil, ""
}

type fieldRow struct {
	ID     string `json:"id"`
	Field  string `json:"field"`
	Type   string `json:"type"`
	Action string `json:"action"`
	Reason string `json:"reason"`
	Value  any    `json:"value,omitempty"`
}
type FieldPlan struct {
	Format   string     `json:"format,omitempty"`
	Template string     `json:"template,omitempty"`
	Cells    int        `json:"cells,omitempty"`
	Database string     `json:"database"`
	Driver   string     `json:"driver"`
	Target   string     `json:"target"`
	Rows     []fieldRow `json:"rows"`
	Issues   []string   `json:"issues"`
	Changes  int        `json:"changes"`
	Applied  int        `json:"applied"`
	Skipped  int        `json:"skipped"`
	Approval string     `json:"approval"`
	Managed  bool       `json:"managed"`
}

func (p FieldPlan) Print(out io.Writer) error {
	fmt.Fprintf(out, "%s %q %s · %d changes, %d unchanged, %d applied\n", p.Driver, p.Database, p.Target, p.Changes, p.Skipped, p.Applied)
	for _, row := range p.Rows {
		fmt.Fprintf(out, "%q %s (%s) %s · %q", row.ID, row.Field, row.Type, row.Action, row.Reason)
		if row.Value != nil {
			v, _ := json.Marshal(row.Value)
			fmt.Fprintf(out, " → %s", v)
		}
		fmt.Fprintln(out)
	}
	if len(p.Issues) > 0 {
		for _, issue := range p.Issues {
			fmt.Fprintln(out, "Blocked", issue)
		}
		if p.Format == "formulas" {
			return errFormula
		}
		if p.Format == "csv" {
			return fmt.Errorf("%w values need review before applying", errCSV)
		}
		return errors.New("preview again with --values FILE containing a JSON array of {id,field,value} corrections")
	}
	if p.Approval != "" {
		fmt.Fprintln(out, "Back up and pause writes. Set KIMEPOP_MIGRATION_ACTOR and repeat this command with --approve", p.Approval)
	}
	if p.Managed {
		fmt.Fprintln(out, "After repairs, run migrate diff, create a revision if needed, then migrate apply and migrate verify.")
	}
	return nil
}

type saveField func(id string, version int, row app.Record, event app.Event) error

var errStaleFields = errors.New("blocked or changed since review, preview again")

// Imported modules can have an identity collection name or domain even
// without the generated IAM flag. Never open them for row corrections.
var identityCollection = regexp.MustCompile(`(?i)^(users?|roles?|permissions?|sessions?|accounts?|credentials?|auth)$`)

func (p Project) MigrateFields(ctx context.Context, target string, input []byte, approval string) (FieldPlan, error) {
	return p.migrateFields(ctx, target, input, approval, nil, false)
}
func (p Project) migrateFields(ctx context.Context, target string, input []byte, approval string, batch *csvBatch, formulas bool) (FieldPlan, error) {
	plan := FieldPlan{Target: target, Driver: p.Driver, Rows: []fieldRow{}, Issues: []string{}}
	var m app.Module
	for _, mod := range p.Modules {
		if mod.Key == target {
			m = mod
		}
	}
	if m.IAM || strings.EqualFold(m.Domain, "iam") || identityCollection.MatchString(target) {
		return plan, errors.New("protected identity modules require a custom migration")
	}
	if target == "" || m.Key == "" || p.Enterprise || m.ExistingTable != nil || m.Storage != "" && m.Storage != "document" || len(m.Rules)+len(m.AccessRules) > 0 || adapters.ValidateCombinations(m.Module) != nil || m.LockPublished || m.PrivacySubject != "" || m.MaterializedSummary {
		return plan, errors.New("requires a standard document module without custom constraints")
	}
	for _, f := range m.Fields {
		if (!formulas && f.Computed != nil) || f.Type == "encrypted" || len(f.Copy)+len(f.RequiredWhen) > 0 || f.Numbering != nil || f.Validator != "" {
			return plan, errors.New("dependent fields require a custom migration")
		}
	}
	if formulas {
		order, err := formulaOrder(m)
		if err != nil {
			return plan, err
		}
		m.Calculations = order
	}
	actor := strings.TrimSpace(os.Getenv("KIMEPOP_MIGRATION_ACTOR"))
	if approval != "" && !regexp.MustCompile(`^[A-Za-z0-9_.@-]{1,128}$`).MatchString(actor) {
		return plan, errors.New("set KIMEPOP_MIGRATION_ACTOR to the operator ID")
	}
	var values []correction
	dec := json.NewDecoder(bytes.NewReader(input))
	dec.DisallowUnknownFields()
	if len(input) > 1<<20 || dec.Decode(&values) != nil || values == nil || dec.Decode(new(any)) != io.EOF {
		return plan, errors.New("expected a JSON array of {id,field,value} corrections up to 1 MiB")
	}
	dsn := os.Getenv("DATABASE_URL")
	review := func(database, revision string, records []legacyNumber, save saveField) error {
		// A storage adapter can retry the entire transaction on a write conflict.
		plan = FieldPlan{Target: target, Driver: p.Driver, Database: database, Managed: revision != "", Rows: []fieldRow{}, Issues: []string{}}
		if formulas {
			plan.Format = "formulas"
		}
		edits := values
		if batch != nil {
			scope, e := p.csvScope(dsn, database)
			if e != nil {
				return e
			}
			edits, e = batch.corrections(&plan, m, records, scope)
			if e != nil || batch.template {
				return e
			}
		}
		return plan.review(m, records, edits, []string{p.Root, p.Name, dsn, revision}, actor, approval, save)
	}
	err := p.fieldDatabase(ctx, m, dsn, approval != "", formulas, review)
	return plan, err
}
func (plan *FieldPlan) review(m app.Module, records []legacyNumber, values []correction, identity []string, actor, approval string, save saveField) error {
	type pair struct{ id, field string }
	fixes := map[pair]any{}
	fills := map[string]correction{}
	transforming := false
	for _, v := range values {
		if v.ID == "" {
			_, duplicate := fills[v.Field]
			if duplicate || !v.validBulk(m.Fields[v.Field]) || v.From != "" && (v.From == v.Field || !guided(m.Fields[v.From])) {
				return errors.New("choose one supported source or constant per field")
			}
			fills[v.Field] = v
			transforming = transforming || v.replaces()
			continue
		}
		if v.From != "" {
			return errors.New("record corrections require a typed value")
		}
		k := pair{v.ID, v.Field}
		if _, dup := fixes[k]; dup || v.Value == nil {
			return errors.New("duplicate or empty correction")
		}
		fixes[k] = v.Value
	}
	ids := map[string]bool{}
	unique := map[pair]bool{}
	var columns [][]string
	combinations := make([]map[string]bool, len(m.Indexes))
	for _, index := range m.Indexes {
		if index.Options.Unique {
			combinations[len(columns)] = make(map[string]bool)
			columns = append(columns, index.Columns())
		}
	}
	pending := map[string]app.Record{}
	names := slices.Sorted(maps.Keys(m.Fields))
	for _, r := range records {
		if r.ID == "" || ids[r.ID] || r.Data[m.ID] != r.ID || r.Version < 1 || r.Version >= 9007199254740991 || fmt.Sprint(r.Data["version"]) != fmt.Sprint(r.Version) {
			return errors.New("invalid record identity or version")
		}
		ids[r.ID] = true
		patch := app.Record{}
		if plan.Format == "formulas" {
			if !csvID.MatchString(r.ID) {
				return errors.New("invalid record identity")
			}
			proposed, items, err := recalculate(m, r.Data)
			if err != nil {
				plan.Issues = append(plan.Issues, r.ID+" · check formula inputs, version and archive state")
			} else {
				patch = proposed
				for _, item := range items {
					item.ID = r.ID
					plan.Rows = append(plan.Rows, item)
				}
				if len(plan.Rows) > 10000 {
					return errors.New("more than 10000 results require an offline migration")
				}
			}
		}
		for _, name := range names {
			f := m.Fields[name]
			if !guided(f) {
				continue
			}
			v, present := r.Data[name]
			if n, ok := v.(json.Number); ok {
				v, _ = n.Float64()
			}
			invalid := f.Validate(v)
			fill, requested := fills[name]
			_, specific := fixes[pair{r.ID, name}]
			replacement, action := fill.replacement(v)
			requested = requested && !fill.replaces()
			candidate := invalid != nil || action != "" || !present && (f.Default != nil && !transforming || requested || specific)
			if plan.Format != "formulas" && candidate && (plan.Format != "csv" || specific) {
				item := fieldRow{ID: r.ID, Field: name, Type: f.Type, Reason: "Missing", Action: "Correct"}
				if invalid != nil {
					item.Reason = invalid.Error()
				}
				k := pair{r.ID, name}
				proposed, ok := fixes[k]
				delete(fixes, k)
				copying := false
				if !ok && action != "" {
					proposed = replacement
					item.Action = action
					item.Reason = "Matching value"
					copying = action == "Trim"
				} else if !ok && !present && requested {
					proposed = fill.Value
					item.Action = "Fill"
					if fill.From != "" {
						copying = true
						item.Action = "Copy from " + fill.From
						proposed = r.Data[fill.From]
						if n, numeric := proposed.(json.Number); numeric {
							proposed, _ = n.Float64()
						}
					}
				} else if !ok && !present && !transforming && f.Default != nil {
					proposed = f.Default
					item.Action = "Default"
				}
				if s, ok := proposed.(string); ok {
					if f.Trim != nil && *f.Trim {
						s = strings.TrimSpace(s)
					}
					if f.Lowercase {
						s = strings.ToLower(s)
					}
					proposed = s
				}
				// Normalization can make a replacement equal to the original.
				unchanged := action != "" && !ok && proposed == v && invalid == nil
				if !unchanged {
					if r.Data["isArchived"] == true || r.Data["status"] == "archived" {
						item.Action = "Blocked"
						plan.Issues = append(plan.Issues, r.ID+" · archived record")
					} else if proposed == nil || f.Validate(proposed) != nil {
						item.Action = "Correct"
						plan.Issues = append(plan.Issues, r.ID+" · check "+name)
					} else {
						if !copying {
							item.Value = proposed
						}
						patch[name] = proposed
						v = proposed
					}
					plan.Rows = append(plan.Rows, item)
				}
			}
			if f.Unique && v != nil {
				k := pair{fmt.Sprint(v), name}
				if unique[k] {
					issue := r.ID + " · duplicate " + name
					if plan.Format == "csv" {
						issue = "CSV conflicts with a unique field."
					}
					plan.Issues = append(plan.Issues, issue)
				}
				unique[k] = true
			}
		}
		// Check the post-migration values against all rows, including unchanged records.
	indexes:
		for i, cols := range columns {
			parts := make([]string, len(cols))
			for j, col := range cols {
				v, ok := patch[col]
				if !ok {
					v = r.Data[col]
				}
				if v == nil {
					continue indexes
				}
				parts[j] = fmt.Sprint(v)
			}
			key, err := json.Marshal(parts)
			if err != nil {
				return err
			}
			signature := digest(key)
			if combinations[i][signature] {
				issue := r.ID + " · duplicate combination " + strings.Join(cols, ", ")
				if plan.Format == "csv" {
					issue = "CSV conflicts with a unique combination."
				}
				plan.Issues = append(plan.Issues, issue)
			}
			combinations[i][signature] = true
		}
		if len(patch) > 0 {
			pending[r.ID] = patch
		}
	}
	if len(fixes) > 0 {
		plan.Issues = append(plan.Issues, "Unknown, protected or already valid correction target.")
	}
	plan.Changes = len(pending)
	plan.Skipped = len(records) - plan.Changes
	if plan.Changes > 0 && len(plan.Issues) == 0 {
		raw, err := json.Marshal([]any{identity, m.Module, records, values, plan})
		if err != nil {
			return err
		}
		plan.Approval = digest(raw)
	}
	if approval == "" {
		return nil
	}
	if approval != plan.Approval {
		return errStaleFields
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for _, r := range records {
		patch := pending[r.ID]
		if patch == nil {
			continue
		}
		row := maps.Clone(r.Data)
		maps.Copy(row, patch)
		who := app.Record{"userId": actor}
		row["version"], row["lastModifiedAt"], row["lastModifiedBy"] = r.Version+1, now, who
		event := app.Event{Module: m.Key, ID: r.ID, Version: r.Version + 1, Actor: who, OccurredAt: now, EventID: rand.Text(), EventName: "SCHEMA_BACKFILL", Reason: "Reviewed field migration", Metadata: app.Record{"approval": approval, "fields": slices.Sorted(maps.Keys(patch))}}
		if plan.Format == "formulas" {
			event.Reason = "Reviewed formula recalculation"
			event.Metadata["fields"] = slices.DeleteFunc(slices.Sorted(maps.Keys(patch)), func(name string) bool { return name == "metadata" })
		}
		if err := save(r.ID, r.Version+1, row, event); err != nil {
			return err
		}
	}
	plan.Applied, plan.Approval = plan.Changes, ""
	return nil
}
