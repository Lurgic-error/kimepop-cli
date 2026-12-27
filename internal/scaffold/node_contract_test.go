package scaffold

import (
	"bufio"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Independent inputs and expected results from the Node 3.3.2 test suites.
// Origin identifies the JS test file and original source line. No Node runtime
// or network is required to replay the cases.
type nodeCase struct {
	Origin, Method, Diagnostic string
	Targets                    map[string]map[string]schema.Field
	Input                      json.RawMessage
	Valid                      bool
	Output                     struct {
		ID, Path, Status                         string
		Display, Actions                         []string
		Custom                                   [][]string
		Domain, Description, BusinessContext     string
		Statuses, Updatable, InputOnly, Sortable []string
		Transitions                              map[string][]string
		ActionRules                              map[string]schema.Action
		Singular, Plural                         string
		Bulk                                     bool
		Fields, Actor                            map[string]schema.Field
		Permissions                              map[string]string
		Managed, Settable, Persisted, Queryable  []string
	}
}

func TestNodeDeclarations(t *testing.T) {
	f, err := os.Open("testdata/node_contract.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	count := 0
	for i := 1; scanner.Scan(); i++ {
		count++
		var tc nodeCase
		if err := json.Unmarshal(scanner.Bytes(), &tc); err != nil {
			t.Fatal(err)
		}
		t.Run(fmt.Sprintf("%03d_%s", i, tc.Origin), func(t *testing.T) {
			var m schema.Module
			var err error
			switch tc.Method {
			case "normalizeActorConfig":
				var cfg config
				if err = json.Unmarshal(tc.Input, &cfg.Actor); err == nil {
					err = cfg.validateActor()
					if err == nil && tc.Valid {
						if len(cfg.Actor) != len(tc.Output.Actor) {
							t.Error("wrong actor field count")
						}
						for name, want := range tc.Output.Actor {
							got := cfg.Actor[name]
							if got.Type != want.Type || got.Index != want.Index || got.Description != want.Description || !reflect.DeepEqual(fieldSchema(got)["example"], want.Example) {
								t.Errorf("actor %s: got %s index %v example %v want %s index %v example %v", name, got.Type, got.Index, got.Example, want.Type, want.Index, want.Example)
							}
						}
					}
				}
			case "parseFieldsFlag":
				var flag string
				if err = json.Unmarshal(tc.Input, &flag); err != nil {
					t.Fatal(err)
				}
				var fields map[string]schema.Field
				fields, _, err = parseFields(flag)
				if err == nil && tc.Valid && !reflect.DeepEqual(fields, tc.Output.Fields) {
					t.Errorf("field flag mismatch %v %v", fields, tc.Output.Fields)
				}
			case "normalizeSpec":
				var spec schema.Spec
				spec, err = parseSpec(tc.Input, false)
				if err == nil {
					key := spec.Name
					parents := map[string]schema.Module{}
					for k, f := range spec.Fields {
						if f.Parent {
							key = "parent/" + spec.Name
							parents["parent"] = schema.Module{Entity: k, Path: "/api/v1/parents"}
							break
						}
					}
					m, err = compile(key, spec, parents)
				}
				if err == nil {
					mux := http.NewServeMux()
					for _, r := range m.Routes {
						if err = checkRoute(mux, r.Method+" "+r.Path); err != nil {
							break
						}
					}
				}
			default:
				t.Fatal(tc.Method)
			}
			if (err == nil) != tc.Valid {
				t.Fatalf("valid=%v, got %v", tc.Valid, err)
			}
			if tc.Diagnostic != "" && (err == nil || !regexp.MustCompile(tc.Diagnostic).MatchString(err.Error())) {
				t.Errorf("expected diagnostic /%s/, got %v", tc.Diagnostic, err)
			}
			if err != nil || tc.Method != "normalizeSpec" {
				return
			}
			want := tc.Output
			if m.Description != want.Description || m.BusinessContext != want.BusinessContext || m.Domain != want.Domain {
				t.Error("module documentation or domain differs")
			}
			if !slices.Equal(m.Statuses, want.Statuses) || !reflect.DeepEqual(m.Transitions, want.Transitions) {
				t.Error("lifecycle graph differs")
			}
			if len(m.CustomActions) != len(want.ActionRules) {
				t.Error("custom action count differs")
			}
			for key, expected := range want.ActionRules {
				got := m.CustomActions[key]
				if got.Target != expected.Target || got.Name != expected.Name || got.Path != expected.Path || !slices.Equal(got.From, expected.From) || !slices.Equal(got.To, expected.To) || !slices.Equal(got.Uses, expected.Uses) || (got.Transaction != nil && *got.Transaction) != *expected.Transaction {
					t.Errorf("action %s target, dependency, transition or transaction differs", key)
				}
				if len(got.Set) != len(expected.Set) || len(got.Input) != len(expected.Input) {
					t.Errorf("action %s set/input count differs", key)
				}
				for k, v := range got.Set {
					if s, ok := v.(string); !ok || s != "now" && s != "actor" && !strings.HasPrefix(s, "input.") {
						if _, obj := v.(map[string]any); !obj {
							v = map[string]any{"literal": v}
						}
					}
					if !reflect.DeepEqual(v, expected.Set[k]) {
						t.Errorf("action %s assignment %s differs", key, k)
					}
				}
				for k, f := range got.Input {
					if actual := normalizedOptions(withExample(k, f)); !reflect.DeepEqual(actual, expected.Input[k]) {
						reportFieldMismatch(t, actual, expected.Input[k])
						t.Errorf("action %s input %s differs", key, k)
					}
				}
			}
			// Node normalizes unlinked copy fields as strings. Go resolves them in
			// the linking pass. Supply minimal target schemas for these single-spec
			// cases. The relation suites use real targets and verify their constraints.
			links := project{modules: map[string]schema.Module{}}
			for _, ref := range m.Fields {
				if ref.Type != "ref" {
					continue
				}
				target := links.modules[ref.To]
				if target.Fields == nil {
					target.Fields = map[string]schema.Field{}
				}
				target.Statuses = append(target.Statuses, ref.Status...)
				for _, src := range ref.Copy {
					field, ok := tc.Targets[ref.To][src]
					if !ok {
						field = schema.Field{Type: "string"}
					}
					target.Fields[src] = field
				}
				if ref.Within != "" {
					target.Fields[ref.Within] = m.Fields[ref.Within]
				}
				links.modules[ref.To] = target
			}
			if err := links.resolveFields(m.Key, m.Fields, m.ID); err != nil {
				t.Fatal(err)
			}
			_, plural, _ := names(m.Name, m.Singular, m.Plural)
			if m.Entity != want.Singular || plural != want.Plural || (m.Bulk == nil || *m.Bulk) != want.Bulk {
				t.Errorf("name or bulk mismatch, %s %s %v expected %s %s %v", m.Entity, plural, m.Bulk, want.Singular, want.Plural, want.Bulk)
			}
			var settable, persisted, queryable, updatable, inputOnly []string
			for _, k := range slices.Sorted(maps.Keys(m.Fields)) {
				f := m.Fields[k]
				w := want.Fields[k]
				// The single-module fixture supplies "parent" for the linker placeholder.
				if w.Parent && w.To == "__parent__" {
					w.To = "parent"
				}
				if got := normalizedOptions(withExample(k, f)); !reflect.DeepEqual(got, w) {
					reportFieldMismatch(t, got, w)
					t.Errorf("field %s: type %s required %t internal %t want %s %t %t", k, f.Type, f.Required, f.Internal, w.Type, w.Required, w.Internal)
				}
				if !f.Locked() {
					updatable = append(updatable, k)
				}
				if f.InputOnly {
					inputOnly = append(inputOnly, k)
				}
				if !f.Internal {
					settable = append(settable, k)
				}
				if !f.InputOnly {
					persisted = append(persisted, k)
				}
				if f.Public() {
					queryable = append(queryable, k)
				}
			}
			if !slices.Equal(settable, want.Settable) || !slices.Equal(persisted, want.Persisted) || !slices.Equal(queryable, want.Queryable) {
				t.Errorf("field visibility differs: %v %v %v", settable, persisted, queryable)
			}
			sortable := append(slices.Clone(queryable), "createdAt", "lastModifiedAt")
			slices.Sort(sortable)
			if !slices.Equal(updatable, want.Updatable) || !slices.Equal(inputOnly, want.InputOnly) || !slices.Equal(sortable, want.Sortable) {
				t.Errorf("update, input-only or sort field lists differ: %v want %v", updatable, want.Updatable)
			}
			slices.Sort(want.Managed)
			if !slices.Equal(slices.Sorted(slices.Values(m.ManagedStatuses)), want.Managed) {
				t.Error("managed statuses differ", m.ManagedStatuses, want.Managed)
			}
			for _, r := range m.Routes {
				key := r.Action
				if _, custom := m.CustomActions[key]; custom {
					// Shared permissions do not add a second registry entry.
					if !slices.ContainsFunc(want.Custom, func(c []string) bool { return c[0] == key && c[2] == r.Permission }) {
						t.Errorf("unexpected custom route grant %s", key)
					}
					continue
				}
				switch key {
				case "find", "list", "lookup":
					key = "read"
				}
				if r.Permission != want.Permissions[key] {
					t.Errorf("%s grant %q want %q", r.Action, r.Permission, want.Permissions[key])
				}
			}
			for k, v := range want.Permissions {
				if !slices.ContainsFunc(m.Routes, func(r schema.Route) bool { return r.Permission == v }) {
					t.Errorf("missing grant %s %s", k, v)
				}
			}
			if m.ID != want.ID || m.BasePath != want.Path || m.InitialStatus != want.Status || !slices.Equal(m.Display, want.Display) {
				t.Errorf("got %s %s %s %v want %s %s %s %v", m.ID, m.BasePath, m.InitialStatus, m.Display, want.ID, want.Path, want.Status, want.Display)
			}
			slices.Sort(want.Actions)
			actual := slices.Clone(m.Actions)
			slices.Sort(actual)
			if !slices.Equal(actual, want.Actions) {
				t.Errorf("actions %v want %v", actual, want.Actions)
			}
			for _, a := range want.Custom {
				if !slices.ContainsFunc(m.Routes, func(r schema.Route) bool {
					return r.Action == a[0] && strings.ToLower(r.Method) == a[1] && r.Permission == a[2] && r.Event == a[3]
				}) {
					t.Errorf("missing action %v", a)
				}
			}
		})
	}
	if count != 299 {
		t.Errorf("replayed %d declarations", count)
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
}

func TestCommonJSRegex(t *testing.T) {
	spec, err := parseSpec([]byte(`module.exports={name:"item",fields:{code:{type:"string",pattern:/^ab[0-9]+$/i}}}`), true)
	if err != nil {
		t.Fatal(err)
	}
	f := spec.Fields["code"]
	if f.Validate("AB2") != nil || f.Validate("bad") == nil {
		t.Fatal("pattern lost")
	}
}

func TestNodeInflection(t *testing.T) {
	for _, name := range []string{"payment_request", "payment-request", "paymentRequest"} {
		if one, many, prefix := names(name, "", ""); one != "paymentRequest" || many != "payment-requests" || prefix != "PAYMENT_REQUEST" {
			t.Error(name, one, many, prefix)
		}
	}
	for one, many := range map[string]string{"asset": "assets", "box": "boxes", "company": "companies", "process": "processes", "invoice": "invoices", "status": "statuses", "analysis": "analyses", "criterion": "criteria", "person": "people", "child": "children", "index": "indices", "news": "news", "staff": "staff", "series": "series", "equipment": "equipment", "data": "data"} {
		if plural(one) != many || singular(many) != one {
			t.Error(one, many)
		}
	}
	if one, many, _ := names("news", "newsItem", "newsItems"); one != "newsItem" || many != "news-items" {
		t.Error(one, many)
	}
}

// Compare explicit Node defaults with the effective Go options. Go uses
// pointers for flags whose zero value differs from an omitted option.
func normalizedOptions(f schema.Field) schema.Field {
	enabled := func(flag *bool) bool { return flag == nil || *flag }
	f.Trim = new(enabled(f.Trim) && slices.Contains([]string{"string", "text", "email"}, f.Type))
	f.Filterable = new(enabled(f.Filterable) && slices.Contains([]string{"enum", "boolean", "objectId", "string", "email", "ref"}, f.Type))
	f.InList = new(enabled(f.InList))
	f.Updatable = new(enabled(f.Updatable) && !f.Parent)
	f.Check = new(f.Checked())
	if f.Type == "ref" {
		if len(f.Copy) > 0 && f.Mode == "" {
			f.Mode = "snapshot"
		}
		if f.OnDelete == "" {
			f.OnDelete = "restrict"
		}
		if f.OnArchive == "" {
			f.OnArchive = "allow"
		}
	}
	return f
}
func reportFieldMismatch(t *testing.T, got, want schema.Field) {
	a, b := reflect.ValueOf(got), reflect.ValueOf(want)
	for i := 0; i < a.NumField(); i++ {
		x, y := a.Field(i).Interface(), b.Field(i).Interface()
		if !reflect.DeepEqual(x, y) {
			l, _ := json.Marshal(x)
			r, _ := json.Marshal(y)
			t.Errorf("%s got %s want %s", a.Type().Field(i).Name, l, r)
		}
	}
}

// A misspelled assignment source must never become persisted text, and an
// object without a literal key must never silently erase the field.
func TestActionAssignmentShape(t *testing.T) {
	for value, valid := range map[string]bool{
		`"inpt.note"`: false, `"raw"`: false, `{"value":"typo"}`: false,
		`{"literal":"value","other":true}`: false, `["unexpected"]`: false,
		`{"literal":"raw"}`: true, `"input.note"`: true,
	} {
		raw := `{"name":"invoice","fields":{"title":"string"},"customActions":{"rename":{"input":{"note":"string!"},"event":"RENAMED","set":{"title":` + value + `}}}}`
		s, err := parseSpec([]byte(raw), false)
		if err != nil {
			t.Fatal(err)
		}
		_, err = compile(s.Name, s, nil)
		if (err == nil) != valid {
			t.Errorf("assignment %s, want valid=%v got %v", value, valid, err)
		}
	}
}
