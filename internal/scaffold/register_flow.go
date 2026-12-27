package scaffold

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"go/format"
	"maps"
	"regexp"
	"slices"
	"strings"

	"golang.org/x/mod/modfile"
	"golang.org/x/mod/module"
)

const flowDir = "internal/application/workflow/"
const commandDir = "internal/adapters/commands/"
const registerAssets = projectAssets + "register/"

var subjectName = regexp.MustCompile(`^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$`)

type flowPolicy struct {
	Rights   map[string][]string `json:"rights"`
	Separate bool                `json:"requiresSeparateSigner"`
	Outcomes []string            `json:"outcomes"`
	Class    string              `json:"class"`
}

func (s *servicePlan) registerFlow() error {
	if !s.spec.RegisterWorkflow {
		return nil
	}
	var design serviceDesign
	if s.spec.Architecture != "strict" || s.spec.Database != "postgres" || json.Unmarshal(s.spec.Metadata, &design) != nil || len(design.Policies) != len(s.spec.Owns) || len(design.Policies) == 0 {
		return errors.New("expected strict PostgreSQL workflow owner with policy per workflow")
	}
	var policies, tests, bindings, routes strings.Builder
	policies.WriteString("package workflow\nvar policies=map[string]policy{\n")
	tests.WriteString("package workflow\nimport \"testing\"\nfunc TestWorkflowRoles(t *testing.T){\n")
	for _, id := range s.spec.Owns {
		var policy flowPolicy
		if json.Unmarshal(design.Policies[id], &policy) != nil || policy.Rights == nil {
			return fmt.Errorf("missing policy for %s", id)
		}
		fmt.Fprintf(&policies, "%q:{rights:%#v,separate:%t,outcomes:%#v,class:%q},\n", id, policy.Rights, policy.Separate, policy.Outcomes, policy.Class)
		fmt.Fprintf(&tests, "t.Run(%q,func(t *testing.T){if Candidate(%q,\"\",\"record\") {t.Fatal(\"unassigned role\")}\n", id, id)
		for _, role := range slices.Sorted(maps.Keys(policy.Rights)) {
			if strings.TrimSpace(role) == "" {
				return errors.New("empty policy role")
			}
			for i, action := range policy.Rights[role] {
				if strings.TrimSpace(action) == "" || slices.Contains(policy.Rights[role][:i], action) {
					return errors.New("invalid or duplicate role action")
				}
				fmt.Fprintf(&tests, "if !Candidate(%q,%q,%q)||Candidate(%q,%q,\"\"){t.Fatal(\"permission mismatch\")}\n", id, role, action, id, role)
			}
		}
		tests.WriteString("})\n")
	}
	tests.WriteString("}\n")
	policies.WriteString("}\nvar operations=map[string]Operation{\n")
	for _, op := range s.operations {
		if op.Private || op.Anonymous || !slices.Contains([]string{"POST", "PUT", "PATCH", "DELETE"}, op.Method) {
			continue
		}
		row := design.Routes[op.ID]
		id, err := workflowFor(s.spec, row, op.ID)
		if err != nil {
			return err
		}
		if id == "" {
			continue
		}
		if !slices.Contains(s.spec.Owns, id) || row["Authentication"] == "" || row["Permission"] != op.Permission || row["Method"] != op.Method || row["Path"] != op.Path {
			return fmt.Errorf("workflow operation mismatch %s", op.ID)
		}
		if !slices.Contains([]string{"create", "revise", "submit", "assess", "return", "record"}, op.Permission) {
			continue
		}
		if !op.Idempotent || op.IfMatch != (op.Permission != "create") {
			return fmt.Errorf("unsafe command headers on %s", op.ID)
		}
		fmt.Fprintf(&policies, "%q:{Workflow:%q,Action:%q,Audience:%q},\n", op.ID, id, op.Permission, row["Authentication"])
		var objectParam string
		if op.Permission != "create" {
			_, tail, ok := strings.Cut(op.Path, "{")
			if !ok || strings.Contains(tail, "{") {
				return fmt.Errorf("expected one workflow object parameter on %s", op.ID)
			}
			objectParam, _, _ = strings.Cut(tail, "}")
		}
		name := strings.ToUpper(op.ID[:1]) + op.ID[1:]
		fmt.Fprintf(&bindings, `%q:{api.Validate%[2]sParameters,func(raw []byte)error{_,err:=api.Decode%[2]sRequest(raw);return err},func(raw []byte)error{_,err:=api.Decode%[2]sResponse(raw);return err},api.%[2]sStatus,%[3]q},
`, op.ID, name, objectParam)
	}
	policies.WriteString("}\n")
	routes.WriteString("package commands\n")
	fmt.Fprintf(&routes, "const Owner=%q\nvar routes=map[string]Route{\n", s.spec.Name)
	for _, r := range design.Referrals {
		if r["Mode"] != "Broker" {
			continue
		}
		if r["Publisher"] != s.spec.Name && r["Recipient"] != s.spec.Name {
			return errors.New("foreign route")
		}
		fmt.Fprintf(&routes, "%q:{ID:%q,From:%q,To:%q,Source:%q,Target:%q,Subject:%q,Reply:%q},\n", r["ID"], r["ID"], r["Publisher"], r["Recipient"], r["Source"], r["Target"], r["Subject"], r["Reply"])
	}
	routes.WriteString("}\n")
	files := map[string]string{flowDir + "policy_gen.go": policies.String(), flowDir + "acceptance_gen_test.go": tests.String(), commandDir + "routes_gen.go": routes.String()}
	for _, file := range []string{"workflow", "workflow_test", "commands", "delivery", "delivery_test", "http"} {
		dir := commandDir
		if strings.HasPrefix(file, "workflow") {
			dir = flowDir
		}
		files[dir+file+".go"] = string(asset(registerAssets + file + ".go.tmpl"))
	}
	if bindings.Len() > 0 {
		files[commandDir+"bindings_gen.go"] = "package commands\nimport api \"" + source + "/internal/adapters/clientapi\"\nfunc init(){validators=map[string]validator{\n" + bindings.String() + "}}"
	}
	if len(design.Broker) > 0 {
		files[commandDir+"jetstream.go"] = string(asset(registerAssets + "jetstream.go.tmpl"))
		s.files["deploy/broker-grants.json"] = fileData(pretty(design.Broker))
	}
	for path, body := range files {
		data, err := format.Source([]byte(banner + strings.ReplaceAll(body, source+"/internal/", "kimepop.local/"+s.spec.Name+"/internal/")))
		if err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
		s.files[path] = fileData(data)
	}
	s.files[commandDir+"schema.sql"] = fileData(asset(registerAssets + "schema.sql.tmpl"))
	s.files["testing/workflow-evidence.json"] = fileData(pretty(design.Evidence))
	return nil
}

// Pin the transport only in services with a registered broker boundary.
func brokerManifest(files plan) error {
	if _, ok := files[commandDir+"jetstream.go"]; !ok {
		return nil
	}
	manifest := files["go.mod"]
	m, err := modfile.Parse("go.mod", manifest.data, nil)
	if err != nil {
		return err
	}
	sums := files["go.sum"]
	raw := string(asset(registerAssets + "go.sum"))
	for line := range strings.Lines(string(asset("go.sum"))) {
		if strings.HasPrefix(line, "github.com/klauspost/compress ") {
			raw += line
		}
	}
	for line := range strings.Lines(raw) {
		f := strings.Fields(line)
		if len(f) != 3 {
			return errors.New("invalid broker dependency")
		}
		if !strings.HasSuffix(f[1], "/go.mod") {
			m.AddNewRequire(f[0], f[1], f[0] != "github.com/nats-io/nats.go")
		}
	}
	merged, err := mergeChecksums(sums.data, []byte(raw))
	if err != nil {
		return err
	}
	var versions []module.Version
	lines := map[module.Version]string{}
	for line := range strings.Lines(string(merged)) {
		fields := strings.Fields(line)
		v := module.Version{Path: fields[0], Version: fields[1]}
		versions = append(versions, v)
		lines[v] = line
	}
	module.Sort(versions)
	var sorted bytes.Buffer
	for _, v := range versions {
		sorted.WriteString(lines[v])
	}
	sums.data = sorted.Bytes()
	m.SortBlocks()
	manifest.data, err = m.Format()
	if err != nil {
		return err
	}
	files["go.mod"], files["go.sum"] = manifest, sums
	return nil
}

// A reviewed manifest can be edited between import and sync. Recheck both
// owners and both directions of every transport grant before writing files.
func (w workspacePlan) checkWorkflowRoutes() error {
	type link struct{ id, source, target, from, to, subject, reply string }
	links := map[string]link{}
	sides := map[string]int{}
	enabled := map[string]bool{}
	for _, s := range w.services {
		if !s.spec.RegisterWorkflow {
			continue
		}
		name := s.spec.Name
		enabled[name] = true
		var d serviceDesign
		if err := json.Unmarshal(s.spec.Metadata, &d); err != nil {
			return err
		}
		expected := map[brokerGrant]bool{}
		seen := map[string]bool{}
		for _, r := range d.Referrals {
			l := link{r["ID"], r["Source"], r["Target"], r["Publisher"], r["Recipient"], r["Subject"], r["Reply"]}
			if l.id == "" || seen[l.id] || w.owners[l.source] != l.from || w.owners[l.target] != l.to || l.from == "" || l.to == "" || (name != l.from && name != l.to) {
				return errors.New("invalid workflow route owner or ID")
			}
			seen[l.id] = true
			if prev, ok := links[l.id]; ok && prev != l {
				return errors.New("inconsistent workflow route")
			}
			links[l.id] = l
			sides[l.id]++
			if l.from == l.to {
				if r["Mode"] != "Local" || l.subject != "" || l.reply != "" {
					return errors.New("invalid local route")
				}
				continue
			}
			if r["Mode"] != "Broker" {
				return errors.New("expected broker route")
			}
			for _, g := range referralGrants(r) {
				expected[g] = true
			}
		}
		for _, r := range d.Broker {
			g := brokerGrant{r["Subject"], r["Publisher"], r["Subscriber"], r["Payload"]}
			if !expected[g] || !subjectName.MatchString(g.subject) || len(g.subject) > 255 {
				return errors.New("unapproved broker grant")
			}
			delete(expected, g)
		}
		if len(expected) > 0 {
			return errors.New("missing workflow grant")
		}
	}
	subjects := map[string]brokerGrant{}
	for id, l := range links {
		if l.from == l.to {
			continue
		}
		if enabled[l.from] && enabled[l.to] && sides[id] != 2 {
			return errors.New("missing peer workflow route")
		}
		for _, g := range []brokerGrant{{l.subject, l.from, l.to, "referral"}, {l.reply, l.to, l.from, "receipt"}} {
			if prev, ok := subjects[g.subject]; ok && prev != g {
				return errors.New("conflicting broker subject")
			}
			subjects[g.subject] = g
		}
	}
	return nil
}
