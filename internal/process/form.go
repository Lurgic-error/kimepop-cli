package process

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

type Form struct {
	Public       bool
	Declarations []string
	Sections     []Section
}
type Section struct {
	Name      string
	Step      int
	Questions []Question
}
type Question struct {
	Key, Kind             string
	Required              bool
	Choices               []string
	VisibleIf, RequiredIf *Condition
	Repeat                int
	Children              []Question
	Product               []string
}
type Answers map[string]any

type Submission struct {
	ID, Tenant, Resource, Owner string
	Public                      bool
	Revision, Version, Step     int
	Definition                  Form
	Answers                     Answers
	Saved, Submitted            time.Time
}

// FileAccess must verify the file belongs to this submission, the principal
// can attach it and the file has passed the service's content checks.
type FileAccess func(principal Principal, submission, file string) bool

var errForm = errors.New("invalid or unauthorized form operation")

func objectSchema() Answers {
	return Answers{"type": "object", "additionalProperties": false, "properties": Answers{}}
}
func addQuestion(schema Answers, known map[string]string, q Question, child bool) error {
	if !identifier.MatchString(q.Key) || known[q.Key] != "" || child && (q.Kind == "group" || q.Kind == "file" || q.VisibleIf != nil || q.RequiredIf != nil || len(q.Product) != 0) {
		return errForm
	}
	prop := Answers{"type": "string", "minLength": 1, "maxLength": 4096}
	for _, condition := range []*Condition{q.RequiredIf, q.VisibleIf} {
		if condition == nil {
			continue
		}
		kind := known[condition.Field]
		if kind == "" || kind == "group" || kind == "file" || kind != "number" && condition.Op != "eq" && condition.Op != "ne" {
			return errForm
		}
		if _, err := condition.match(Facts{condition.Field: condition.Value}); err != nil {
			return errForm
		}
	}
	if q.Kind != "group" && (q.Repeat != 0 || len(q.Children) != 0) || q.Kind != "choice" && len(q.Choices) != 0 || q.Kind != "number" && len(q.Product) != 0 {
		return errForm
	}
	switch q.Kind {
	case "choice":
		if len(q.Choices) == 0 || len(q.Choices) > 512 {
			return errForm
		}
		for i, v := range q.Choices {
			if strings.TrimSpace(v) == "" || slices.Contains(q.Choices[:i], v) {
				return errForm
			}
		}
		prop["enum"] = q.Choices
	case "number":
		prop["pattern"] = number.String()
		prop["maxLength"] = 128
		if len(q.Product) != 0 {
			if len(q.Product) != 2 || q.Required || q.RequiredIf != nil {
				return errForm
			}
			for _, key := range q.Product {
				if known[key] != "number" {
					return errForm
				}
			}
			prop["readOnly"] = true
		}
	case "group":
		if q.Repeat < 1 || q.Repeat > 100 || len(q.Children) == 0 || len(q.Children) > 64 {
			return errForm
		}
		item := objectSchema()
		names := map[string]string{}
		for _, sub := range q.Children {
			if err := addQuestion(item, names, sub, true); err != nil {
				return err
			}
		}
		prop = Answers{"type": "array", "items": item, "maxItems": q.Repeat, "minItems": 1}
	case "text", "file":
	default:
		return errForm
	}
	known[q.Key] = q.Kind
	schema["properties"].(Answers)[q.Key] = prop
	if q.Required && q.VisibleIf == nil {
		required, _ := schema["required"].([]string)
		schema["required"] = append(required, q.Key)
	}
	return nil
}

// Schema supplies the structural schema and ordered rendering metadata.
// Conditional rules and calculations are authoritative on submission.
func (f Form) Schema() (Answers, error) {
	s := objectSchema()
	s["$schema"] = "https://json-schema.org/draft/2020-12/schema"
	s["x-sections"] = f.Sections
	keys := map[string]string{}
	if len(f.Sections) == 0 || len(f.Sections) > 128 || len(f.Declarations) > 64 {
		return nil, errForm
	}
	step := 0
	for _, section := range f.Sections {
		if !identifier.MatchString(section.Name) || section.Step < 1 || section.Step < step || section.Step > step+1 || len(section.Questions) == 0 {
			return nil, errForm
		}
		step = section.Step
		for _, q := range section.Questions {
			if len(keys) >= 512 || addQuestion(s, keys, q, false) != nil {
				return nil, errForm
			}
		}
	}
	required, _ := s["required"].([]string)
	for _, k := range f.Declarations {
		if !identifier.MatchString(k) || keys[k] != "" {
			return nil, errForm
		}
		keys[k] = "declaration"
		s["properties"].(Answers)[k] = Answers{"const": true}
		required = append(required, k)
	}
	if len(required) > 0 {
		s["required"] = required
	}
	return s, nil
}
func (f Form) Propose(h *History[Form], p Principal, at time.Time, valid Interval, prior int, reason string) error {
	if _, err := f.Schema(); err != nil || h == nil {
		return errForm
	}
	return h.Propose(p, at, valid, f, prior, reason)
}
func OpenForm(h History[Form], p Principal, at time.Time, id string, public bool) (Submission, error) {
	if p.Tenant != h.Tenant || p.Tenant == "" || p.ID == "" || id == "" || p.Automated || !public && !p.allows(h.Tenant, h.Resource+":submit") {
		return Submission{}, errForm
	}
	r, ok := h.At(at, at)
	if !ok || public && !r.Value.Public {
		return Submission{}, errForm
	}
	if _, err := r.Value.Schema(); err != nil {
		return Submission{}, err
	}
	return Submission{ID: id, Owner: p.ID, Tenant: h.Tenant, Resource: h.Resource, Version: r.Number, Definition: r.Value, Public: public, Saved: at, Step: 1}, nil
}

func (s Submission) validate(p Principal, questions []Question, row Answers, final bool, files FileAccess) error {
	facts := Facts{}
	for _, q := range questions {
		v, present := row[q.Key]
		matches := func(c *Condition) bool {
			if c == nil {
				return false
			}
			ok, _ := c.match(facts)
			return ok
		}
		if q.VisibleIf != nil && !matches(q.VisibleIf) {
			if present {
				return errForm
			}
			continue
		}
		if len(q.Product) > 0 {
			if present {
				return errForm
			}
			x, e := decimal(facts[q.Product[0]])
			y, e2 := decimal(facts[q.Product[1]])
			if e != nil || e2 != nil {
				if final {
					return errForm
				}
				continue
			}
			x.Mul(x, y)
			scale, exact := x.FloatPrec()
			if !exact {
				return errForm
			}
			result := x.FloatString(scale)
			if len(result) > 128 {
				return errForm
			}
			row[q.Key], facts[q.Key] = result, result
			continue
		}
		if !present {
			if final && (q.Required || matches(q.RequiredIf)) {
				return errForm
			}
			continue
		}
		if q.Kind == "group" {
			items, ok := v.([]any)
			if !ok || len(items) == 0 || len(items) > q.Repeat {
				return errForm
			}
			for _, item := range items {
				sub, ok := item.(map[string]any)
				if !ok {
					return errForm
				}
				for key := range sub {
					if !slices.ContainsFunc(q.Children, func(q Question) bool { return key == q.Key }) {
						return errForm
					}
				}
				if err := s.validate(p, q.Children, sub, final, files); err != nil {
					return err
				}
			}
			continue
		}
		str, ok := v.(string)
		if !ok || strings.TrimSpace(str) == "" || len(str) > 4096 {
			return errForm
		}
		switch q.Kind {
		case "number":
			if _, err := decimal(str); err != nil {
				return err
			}
		case "choice":
			if !slices.Contains(q.Choices, str) {
				return errForm
			}
		case "file":
			if files == nil || !files(p, s.ID, str) {
				return errForm
			}
		}
		facts[q.Key] = str
	}
	return nil
}

// Save accepts a complete draft snapshot. Store using an optimistic revision
// check in the owning repository. The submission ID and guest identity must
// be issued by the server.
func (s *Submission) Save(p Principal, revision int, at time.Time, input Answers, step int, final bool, files FileAccess) error {
	if p.ID == "" || p.ID != s.Owner || p.Tenant != s.Tenant || p.Automated || s.Version < 1 || !s.Submitted.IsZero() || revision != s.Revision || at.Before(s.Saved) || !s.Public && !p.allows(s.Tenant, s.Resource+":submit") || s.Public && !s.Definition.Public {
		return errForm
	}
	schema, err := s.Definition.Schema()
	if err != nil {
		return err
	}
	last := s.Definition.Sections[len(s.Definition.Sections)-1].Step
	if step < 1 || step > last || step > s.Step+1 || final && step != last {
		return errForm
	}
	row, err := clone(input)
	if err != nil || row == nil {
		return errForm
	}
	for key := range row {
		if schema["properties"].(Answers)[key] == nil {
			return errForm
		}
	}
	for _, key := range s.Definition.Declarations {
		val, found := row[key]
		b, ok := val.(bool)
		if found && !ok || final && !b {
			return errForm
		}
	}
	var questions []Question
	for _, section := range s.Definition.Sections {
		if section.Step > step {
			for _, q := range section.Questions {
				if _, ok := row[q.Key]; ok {
					return errForm
				}
			}
			continue
		}
		questions = append(questions, section.Questions...)
	}
	if err = s.validate(p, questions, row, final, files); err != nil {
		return err
	}
	s.Revision++
	s.Saved, s.Answers, s.Step = at, row, step
	if final {
		s.Submitted = at
	}
	return nil
}

// ExportForms accepts an already record-authorized selection.
func ExportForms(p Principal, resource string, rows []Submission) ([]byte, error) {
	if resource == "" || !p.allows(p.Tenant, resource+":export") {
		return nil, errForm
	}
	result := []Answers{}
	for _, row := range rows {
		if row.Tenant != p.Tenant || row.Resource != resource || row.Submitted.IsZero() {
			return nil, errForm
		}
		result = append(result, Answers{"id": row.ID, "version": row.Version, "submitted": row.Submitted, "answers": row.Answers})
	}
	return json.Marshal(result)
}
