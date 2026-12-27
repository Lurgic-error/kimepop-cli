package scaffold

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
)

var pgName = regexp.MustCompile(`^[a-z_][a-z_0-9]{0,62}$`)
var pgType = regexp.MustCompile(`^(uuid|boolean|date|timestamptz|integer|bigint|text|numeric\([1-9][0-9]?,[0-9]{1,2}\)|varchar\([1-9][0-9]{0,4}\))( REFERENCES [a-z_][a-z_0-9]{0,62})?( NOT NULL)?( CHECK .+)?$`)
var lengthCheck = regexp.MustCompile(`^ CHECK \(length\(btrim\("[a-z_][a-z_0-9]*"\)\) BETWEEN 1 AND ([1-9][0-9]{0,5})\)$`)

func tableName(row registerRow) (string, error) {
	parts := strings.Split(row["Table"], ".")
	if len(parts) > 2 || !pgName.MatchString(parts[0]) || !pgName.MatchString(parts[len(parts)-1]) {
		return "", errors.New("invalid register table")
	}
	return parts[len(parts)-1], nil
}

// Parse a deliberately small declarative subset. Never copy raw DDL, joins,
// reference targets, defaults, functions or arbitrary expressions to SQL.
func registerColumn(row registerRow) (string, error) {
	name := row["Column"]
	m := pgType.FindStringSubmatch(row["DDL"])
	if !pgName.MatchString(name) || strings.HasPrefix(name, "kp_") || m == nil || !validBool(row["Required"]) || (m[3] != "") != strings.EqualFold(row["Required"], "true") || m[2] != "" && m[1] != "uuid" {
		return "", errors.New("invalid register column type or nullability")
	}
	col := `"` + name + `"`
	out := col + " " + m[1]
	if m[3] != "" {
		out += " NOT NULL"
	}
	if m[4] == "" {
		return out, nil
	}
	if m[1] == "integer" || m[1] == "bigint" || strings.HasPrefix(m[1], "numeric(") {
		for _, op := range []string{">=", ">"} {
			check := " CHECK (" + col + op + "0)"
			if m[4] == check {
				return out + check, nil
			}
		}
	}
	if m[1] == "text" || strings.HasPrefix(m[1], "varchar(") {
		if fields := lengthCheck.FindStringSubmatch(m[4]); fields != nil {
			check := " CHECK (length(btrim(" + col + ")) BETWEEN 1 AND " + fields[1] + ")"
			if m[4] == check {
				return out + check, nil
			}
		}
	}
	return "", errors.New("unsupported column constraint")
}

func (s *servicePlan) storageProposal() error {
	if !s.spec.RegisterStorage {
		return nil
	}
	var design serviceDesign
	if s.spec.Runtime != "go" || s.spec.Database != "postgres" || json.Unmarshal(s.spec.Metadata, &design) != nil || len(design.Fields) == 0 {
		return errors.New("expected PostgreSQL field register")
	}
	type table struct {
		workflow, source string
		child            bool
		columns          map[string]string
	}
	tables := map[string]*table{}
	parents := map[string]string{}
	for _, row := range design.Fields {
		id := row["Workflow"]
		name, err := tableName(row)
		if err != nil {
			return err
		}
		column, err := registerColumn(row)
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		if !slices.Contains(s.spec.Owns, id) {
			return errors.New("field outside workflow owner")
		}
		child := strings.Contains(row["BodyPath"], "[].")
		if !child {
			if parents[id] != "" && parents[id] != name {
				return errors.New("multiple root tables for workflow")
			}
			parents[id] = name
		}
		t := tables[name]
		if t == nil {
			t = &table{id, row["Table"], child, map[string]string{}}
			tables[name] = t
		}
		if t.workflow != id || t.child != child || t.source != row["Table"] || t.columns[row["Column"]] != "" {
			return fmt.Errorf("ambiguous table or duplicate column in %s", name)
		}
		t.columns[row["Column"]] = column
	}
	var b strings.Builder
	b.WriteString("-- Initial proposal for an empty, private PostgreSQL schema only.\n-- Review access, attestation, retention and rollback before adoption.\nBEGIN;\n")
	for _, child := range []bool{false, true} {
		for _, name := range slices.Sorted(maps.Keys(tables)) {
			t := tables[name]
			if t.child != child {
				continue
			}
			key := `"kp_tenant", "kp_revision"`
			cols := []string{`"kp_tenant" text NOT NULL CHECK (length(btrim("kp_tenant")) > 0)`, `"kp_revision" uuid NOT NULL`}
			if child {
				cols = append(cols, `"kp_position" integer NOT NULL CHECK ("kp_position" >= 0)`)
			}
			for _, k := range slices.Sorted(maps.Keys(t.columns)) {
				cols = append(cols, t.columns[k])
			}
			if child {
				parent := parents[t.workflow]
				if parent == "" {
					return errors.New("missing parent table")
				}
				cols = append(cols, `PRIMARY KEY (`+key+`, "kp_position")`, `FOREIGN KEY (`+key+`) REFERENCES "`+parent+`" (`+key+`)`)
			} else {
				cols = append(cols, "PRIMARY KEY ("+key+")")
			}
			fmt.Fprintf(&b, "CREATE TABLE \"%s\" (\n  %s\n);\n", name, strings.Join(cols, ",\n  "))
		}
	}
	b.WriteString("COMMIT;\n")
	s.files["db/proposals/initial.sql"] = fileData([]byte(b.String()))
	return nil
}

// When a placement or broker register is supplied, every declared edge
// must be accounted for in both directions, with no additional subjects.
type brokerGrant struct{ subject, from, to, payload string }

func referralGrants(row registerRow) []brokerGrant {
	from, to := row["Publisher"], row["Recipient"]
	return []brokerGrant{{row["Subject"], from, to, "referral"}, {row["Reply"], to, from, "receipt"}}
}
func (r *registers) verifyPlacement() error {
	expected := map[brokerGrant]bool{}
	subjects := map[string]brokerGrant{}
	tables := map[[2]string]string{}
	for name, d := range r.designs {
		for _, row := range d.Fields {
			if _, ok := row["DDL"]; !ok {
				continue
			}
			key, err := tableName(row)
			if err != nil {
				return err
			}
			r.services[name].RegisterStorage = true
			tables[[2]string{row["Workflow"], key}] = name
		}
		for _, row := range d.Referrals {
			if row["Mode"] != "Broker" || row["Publisher"] != name {
				continue
			}
			for _, g := range referralGrants(row) {
				if prev, ok := subjects[g.subject]; !subjectName.MatchString(g.subject) || len(g.subject) > 255 || ok && prev != g {
					return errors.New("invalid or conflicting broker subject")
				}
				subjects[g.subject] = g
				expected[g] = true
			}
		}
	}
	if _, err := r.root.Lstat("registers/Data.csv"); !os.IsNotExist(err) {
		err = r.rows("registers/Data.csv", "Table Service Workflow", false, func(row registerRow) error {
			if row["Workflow"] == "" {
				return nil
			}
			key := [2]string{row["Workflow"], row["Table"]}
			if tables[key] == "" || tables[key] != row["Service"] {
				return errors.New("invalid table placement")
			}
			delete(tables, key)
			return nil
		})
		if err != nil {
			return err
		}
		if len(tables) > 0 {
			return errors.New("missing workflow table placement")
		}
	}
	if _, err := r.root.Lstat("registers/Broker-ACL.csv"); os.IsNotExist(err) {
		if len(expected) > 0 {
			return errors.New("broker referrals require an explicit Broker-ACL.csv")
		}
		return nil
	}
	err := r.rows("registers/Broker-ACL.csv", "Subject Publisher Subscriber Payload", false, func(row registerRow) error {
		g := brokerGrant{row["Subject"], row["Publisher"], row["Subscriber"], row["Payload"]}
		if !expected[g] || strings.ContainsAny(g.subject, " *>\t\r\n") {
			return errors.New("unexpected or duplicate broker grant")
		}
		delete(expected, g)
		for _, n := range []string{g.from, g.to} {
			r.designs[n].Broker = append(r.designs[n].Broker, row)
		}
		return nil
	})
	if err != nil {
		return err
	}
	if len(expected) > 0 {
		return errors.New("missing broker grants")
	}
	return nil
}
