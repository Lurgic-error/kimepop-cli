package scaffold

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Imported specifications are review material, never executable SQL or grants.
type registerRow map[string]string
type serviceDesign struct {
	Broker    []registerRow              `json:"broker,omitempty"`
	Service   registerRow                `json:"service"`
	Workflows map[string]registerRow     `json:"workflows,omitempty"`
	Fields    []registerRow              `json:"fields,omitempty"`
	Policies  map[string]json.RawMessage `json:"policies,omitempty"`
	Routes    map[string]registerRow     `json:"routes,omitempty"`
	Referrals []registerRow              `json:"referrals,omitempty"`
	Evidence  []registerRow              `json:"evidence,omitempty"`
}
type registers struct {
	root      *os.Root
	stage     string
	remaining int64
	services  map[string]*serviceSpec
	designs   map[string]*serviceDesign
	owners    map[string]string
}

func (r *registers) read(name string, optional bool) ([]byte, error) {
	info, err := r.root.Lstat(name)
	if optional && os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > 16<<20 || info.Size() > r.remaining {
		return nil, fmt.Errorf("invalid or oversized input %s", name)
	}
	f, err := r.root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, info.Size()+1))
	if err != nil || int64(len(b)) != info.Size() || !utf8.Valid(b) {
		return nil, fmt.Errorf("cannot read stable UTF-8 input %s", name)
	}
	r.remaining -= int64(len(b))
	if strings.HasSuffix(name, ".json") && schema.CheckJSON(b) != nil {
		return nil, fmt.Errorf("invalid JSON in %s", name)
	}
	return b, nil
}

func (r *registers) rows(file, required string, optional bool, visit func(registerRow) error) error {
	data, err := r.read(file, optional)
	if err != nil || data == nil {
		return err
	}
	reader := csv.NewReader(bytes.NewReader(bytes.TrimPrefix(data, []byte("\ufeff"))))
	header, err := reader.Read()
	if err != nil || len(header) > 256 {
		return fmt.Errorf("invalid header in %s", file)
	}
	columns := map[string]bool{}
	for _, k := range header {
		if k == "" || columns[k] || strings.TrimSpace(k) != k {
			return fmt.Errorf("invalid or duplicate column in %s", file)
		}
		columns[k] = true
	}
	for _, k := range strings.Fields(required) {
		if !columns[k] {
			return fmt.Errorf("missing %s column in %s", k, file)
		}
	}
	for i := 2; ; i++ {
		values, err := reader.Read()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil || i > 100001 {
			return fmt.Errorf("invalid register %s row %d", file, i)
		}
		row := registerRow{}
		for j, key := range header {
			row[key] = values[j]
		}
		if err = visit(row); err != nil {
			return fmt.Errorf("%s row %d: %w", file, i, err)
		}
	}
}

func (r *registers) collect() error {
	err := r.rows("registers/Services.csv", "Service Runtime Database Workflows Routes", false, func(row registerRow) error {
		name := row["Service"]
		if !pathRE.MatchString(name) || r.services[name] != nil || len(r.services) >= 256 {
			return errors.New("invalid or duplicate service")
		}
		s := &serviceSpec{Name: name}
		switch strings.ToLower(row["Runtime"]) {
		case "go":
			s.Runtime = "go"
			s.Architecture = "strict"
			s.Database = "postgres"
			s.DatabaseName = row["Database"]
			if !dbName.MatchString(s.DatabaseName) || strings.EqualFold(s.DatabaseName, "stateless") {
				return errors.New("expected private database name")
			}
		case "external", "python":
			s.Runtime = "external"
		default:
			return errors.New("expected Go, Python or external runtime")
		}
		r.services[name] = s
		r.designs[name] = &serviceDesign{Service: row, Workflows: map[string]registerRow{}, Policies: map[string]json.RawMessage{}, Routes: map[string]registerRow{}}
		return nil
	})
	if err != nil {
		return err
	}
	err = r.rows("registers/Ownership.csv", "ID Service Database", false, func(row registerRow) error {
		id, name := row["ID"], row["Service"]
		s := r.services[name]
		if !dbName.MatchString(id) || r.owners[id] != "" || s == nil || row["Database"] != r.designs[name].Service["Database"] {
			return errors.New("invalid workflow, owner or database")
		}
		r.owners[id] = name
		s.Owns = append(s.Owns, id)
		r.designs[name].Workflows[id] = row
		return nil
	})
	if err != nil {
		return err
	}
	for name, s := range r.services {
		declared := strings.Fields(r.designs[name].Service["Workflows"])
		slices.Sort(declared)
		slices.Sort(s.Owns)
		if !slices.Equal(declared, s.Owns) {
			return fmt.Errorf("workflow ownership mismatch for %s", name)
		}
	}
	err = r.rows("registers/Routes.csv", "Operation Method Path Permission Authentication IfMatch Service", false, func(row registerRow) error {
		id, name := row["Operation"], row["Service"]
		d := r.designs[name]
		if d == nil || id == "" || d.Routes[id] != nil || row["Permission"] == "" || row["Authentication"] == "" {
			return errors.New("invalid or duplicate route")
		}
		if row["Authentication"] == "anonymous" {
			r.services[name].Anonymous = append(r.services[name].Anonymous, id)
		}
		d.Routes[id] = row
		return nil
	})
	if err != nil {
		return err
	}
	return r.details()
}

func (r *registers) details() error {
	seen := map[[2]string]bool{}
	err := r.rows("inputs/Fields.csv", "Workflow Table Column BodyPath Required Class", true, func(row registerRow) error {
		key := [2]string{row["Workflow"], row["BodyPath"]}
		d := r.designs[r.owners[key[0]]]
		if d == nil || seen[key] || key[1] == "" || row["Table"] == "" || row["Column"] == "" || row["Class"] == "" || !validBool(row["Required"]) {
			return errors.New("invalid or duplicate workflow field")
		}
		seen[key] = true
		d.Fields = append(d.Fields, row)
		return nil
	})
	if err != nil {
		return err
	}
	raw, err := r.read("inputs/policy.json", true)
	if err != nil {
		return err
	}
	if raw != nil {
		var policies map[string]json.RawMessage
		if json.Unmarshal(raw, &policies) != nil || len(policies) != len(r.owners) {
			return errors.New("expected one policy per workflow")
		}
		for id, policy := range policies {
			d := r.designs[r.owners[id]]
			var entry struct{ Rights map[string][]string }
			if d == nil || json.Unmarshal(policy, &entry) != nil || entry.Rights == nil {
				return errors.New("invalid workflow policy or owner")
			}
			d.Policies[id] = policy
		}
	}
	evidence := map[string]bool{}
	err = r.rows("registers/Workflow-evidence.csv", "ID Service", true, func(row registerRow) error {
		id := row["ID"]
		name := r.owners[id]
		if name == "" || name != row["Service"] || evidence[id] {
			return errors.New("invalid workflow evidence owner")
		}
		evidence[id] = true
		r.designs[name].Evidence = append(r.designs[name].Evidence, row)
		return nil
	})
	if err != nil {
		return err
	}
	ids := map[string]bool{}
	return r.rows("registers/Referrals.csv", "ID Source Target Publisher Recipient Mode Subject Reply", true, func(row registerRow) error {
		from, to := r.owners[row["Source"]], r.owners[row["Target"]]
		if from == "" || to == "" || from != row["Publisher"] || to != row["Recipient"] || row["ID"] == "" || ids[row["ID"]] {
			return errors.New("invalid referral ownership or duplicate ID")
		}
		ids[row["ID"]] = true
		if from == to {
			if row["Mode"] != "Local" || row["Subject"] != "" || row["Reply"] != "" {
				return errors.New("expected local referral")
			}
		} else {
			if row["Mode"] != "Broker" || row["Subject"] == "" || row["Reply"] == "" {
				return errors.New("expected broker referral")
			}
			r.designs[to].Referrals = append(r.designs[to].Referrals, row)
		}
		r.designs[from].Referrals = append(r.designs[from].Referrals, row)
		return nil
	})
}

func validBool(value string) bool {
	return strings.EqualFold(value, "true") || strings.EqualFold(value, "false")
}

// Split private operations by producer, retaining shared components and
// path parameters without copying any other owner's methods into the slice.
func (r *registers) private() error {
	raw, err := r.read("contracts/internal.json", true)
	if err != nil || raw == nil {
		return err
	}
	var doc map[string]json.RawMessage
	var paths map[string]map[string]json.RawMessage
	if json.Unmarshal(raw, &doc) != nil || json.Unmarshal(doc["paths"], &paths) != nil || len(paths) == 0 {
		return errors.New("invalid internal contract")
	}
	byOwner := map[string]map[string]map[string]json.RawMessage{}
	for path, methods := range paths {
		found := false
		for method, data := range methods {
			if method == "parameters" || method == "summary" || method == "description" {
				continue
			}
			var op struct {
				Owner string `json:"x-owner"`
			}
			if json.Unmarshal(data, &op) != nil || r.services[op.Owner] == nil {
				return fmt.Errorf("unknown private owner on %s", path)
			}
			found = true
			if byOwner[op.Owner] == nil {
				byOwner[op.Owner] = map[string]map[string]json.RawMessage{}
			}
			slice := byOwner[op.Owner]
			if slice[path] == nil {
				slice[path] = map[string]json.RawMessage{}
				for _, k := range []string{"parameters", "summary", "description"} {
					if methods[k] != nil {
						slice[path][k] = methods[k]
					}
				}
			}
			slice[path][method] = data
		}
		if !found {
			return errors.New("empty internal path")
		}
	}
	for name, paths := range byOwner {
		doc["paths"] = pretty(paths)
		file := name + ".private.json"
		r.services[name].PrivateAPI = file
		if err = os.WriteFile(filepath.Join(r.stage, file), pretty(doc), 0600); err != nil {
			return err
		}
	}
	return nil
}

func (r *registers) manifest() (workspacePlan, error) {
	var empty workspacePlan
	if err := r.collect(); err != nil {
		return empty, err
	}
	if err := r.verifyPlacement(); err != nil {
		return empty, err
	}
	if err := r.private(); err != nil {
		return empty, err
	}
	var services []*serviceSpec
	for _, name := range slices.Sorted(maps.Keys(r.services)) {
		s, d := r.services[name], r.designs[name]
		if strconv.Itoa(len(d.Routes)) != d.Service["Routes"] {
			return empty, fmt.Errorf("route count mismatch for %s", name)
		}
		raw, err := r.read("services/"+name+"/openapi.json", len(d.Routes) == 0)
		if err != nil {
			return empty, err
		}
		if raw != nil {
			if err = checkAudiences(raw, d); err != nil {
				return empty, fmt.Errorf("%s: %w", name, err)
			}
			s.OpenAPI = name + ".client.json"
			if err = os.WriteFile(filepath.Join(r.stage, s.OpenAPI), raw, 0600); err != nil {
				return empty, err
			}
		}
		s.RegisterWorkflow = s.Runtime == "go" && len(d.Policies) > 0
		s.Metadata = pretty(d)
		services = append(services, s)
	}
	input := filepath.Join(r.stage, "workspace.json")
	if err := os.WriteFile(input, pretty(object{"registerPackages": true, "services": services}), 0600); err != nil {
		return empty, err
	}
	plan, err := loadWorkspace(input)
	if err != nil {
		return empty, err
	}
	for _, op := range plan.routes {
		routes := r.designs[op.Service].Routes
		row := routes[op.ID]
		if row == nil || op.Path != row["Path"] || op.Method != row["Method"] || op.Permission != row["Permission"] || !validBool(row["IfMatch"]) || op.IfMatch != strings.EqualFold(row["IfMatch"], "true") {
			return empty, fmt.Errorf("route mismatch for %s / %s", op.Service, op.ID)
		}
		delete(routes, op.ID)
	}
	for name, d := range r.designs {
		if len(d.Routes) != 0 {
			return empty, fmt.Errorf("missing contract routes for %s", name)
		}
	}
	return plan, nil
}

func checkAudiences(raw []byte, d *serviceDesign) error {
	type requirements []map[string][]string
	var doc struct {
		Security requirements
		Paths    map[string]map[string]json.RawMessage
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return err
	}
	for _, methods := range doc.Paths {
		for method, data := range methods {
			if method == "parameters" || method == "description" || method == "summary" {
				continue
			}
			var op struct {
				OperationID string
				Security    requirements
				Responses   map[string]json.RawMessage
			}
			op.Security = slices.Clone(doc.Security)
			for i := range op.Security {
				op.Security[i] = maps.Clone(op.Security[i])
			}
			if json.Unmarshal(data, &op) != nil {
				return errors.New("invalid operation")
			}
			row := d.Routes[op.OperationID]
			audience := row["Authentication"]
			allowed := audience == "anonymous" && op.Security != nil && len(op.Security) == 0
			if audience != "anonymous" && len(op.Security) == 1 && len(op.Security[0]) == 1 {
				_, allowed = op.Security[0][audience]
			}
			if !allowed || row["Success"] != "" && op.Responses[row["Success"]] == nil {
				return fmt.Errorf("authentication or status mismatch for %s", op.OperationID)
			}
		}
	}
	return nil
}

func importRegisters(source, dest string, dry bool, out io.Writer) error {
	if _, err := os.Lstat(dest); !os.IsNotExist(err) {
		return errors.New("expected a new specification directory")
	}
	root, err := os.OpenRoot(source)
	if err != nil {
		return err
	}
	defer root.Close()
	stage, err := os.MkdirTemp(filepath.Dir(dest), ".registers-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	r := registers{root: root, stage: stage, remaining: 128 << 20, services: map[string]*serviceSpec{}, designs: map[string]*serviceDesign{}, owners: map[string]string{}}
	w, err := r.manifest()
	if err != nil {
		return err
	}
	private := 0
	for _, s := range w.services {
		for _, op := range s.operations {
			if op.Private {
				private++
			}
		}
	}
	fmt.Fprintf(out, "%d services, %d owners, %d gateway operations, %d private operations\n", len(w.services), len(w.owners), len(w.routes), private)
	if dry {
		return nil
	}
	return os.Rename(stage, dest)
}
