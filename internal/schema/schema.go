// Package schema defines the contract shared by the generator and the API.
package schema

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

var reservedFields = strings.Fields("constructor toString hasOwnProperty valueOf isPrototypeOf propertyIsEnumerable toLocaleString id status isArchived archivedAt archivedBy archiveReason createdAt createdBy lastModifiedAt lastModifiedBy version metadata")

// ReservedField protects the generated record identity and lifecycle fields
// both at declaration time and when applying synchronized copies.
func ReservedField(name, id string) bool {
	return name == id || name == "_id" || slices.Contains(reservedFields, name)
}

type Field struct {
	ExactMatch       bool              `json:"exactMatch,omitempty"`
	Classification   string            `json:"classification,omitempty"`
	ReadPermission   string            `json:"readPermission,omitempty"`
	WritePermission  string            `json:"writePermission,omitempty"`
	Mask             string            `json:"mask,omitempty"`
	ExternalContract string            `json:"externalContract,omitempty"`
	OneToOne         bool              `json:"oneToOne,omitempty"`
	AuthorizeLink    bool              `json:"authorizeLink,omitempty"`
	HierarchyDepth   int               `json:"hierarchyDepth,omitempty"`
	Validator        string            `json:"validator,omitempty"`
	Targets          []string          `json:"targets,omitempty"`
	Computed         *Formula          `json:"computed,omitempty"`
	Numbering        *Numbering        `json:"numbering,omitempty"`
	Currencies       []string          `json:"currencies,omitempty"`
	Units            []string          `json:"units,omitempty"`
	MinExact         string            `json:"minExact,omitempty"`
	MaxExact         string            `json:"maxExact,omitempty"`
	MinItems         *int              `json:"minItems,omitempty"`
	MaxItems         *int              `json:"maxItems,omitempty"`
	UniqueItems      bool              `json:"uniqueItems,omitempty"`
	Properties       map[string]Field  `json:"properties,omitempty"`
	RequiredWhen     map[string]any    `json:"requiredWhen,omitempty"`
	VisibleWhen      map[string]any    `json:"visibleWhen,omitempty"`
	MutableWhen      map[string]any    `json:"mutableWhen,omitempty"`
	Precision        int               `json:"precision,omitempty"`
	Scale            int               `json:"scale,omitempty"`
	Immutable        bool              `json:"immutable,omitempty"`
	Internal         bool              `json:"internal,omitempty"`
	InputOnly        bool              `json:"inputOnly,omitempty"`
	Trim             *bool             `json:"trim,omitempty"`
	Lowercase        bool              `json:"lowercase,omitempty"`
	Searchable       bool              `json:"searchable,omitempty"`
	Filterable       *bool             `json:"filterable,omitempty"`
	InList           *bool             `json:"inList,omitempty"`
	Ref              string            `json:"ref,omitempty"`
	Within           string            `json:"within,omitempty"`
	Copy             map[string]string `json:"copy,omitempty"`
	Mode             string            `json:"mode,omitempty"`
	Check            *bool             `json:"check,omitempty"`
	Type             string            `json:"type"`
	Required         bool              `json:"required,omitempty"`
	Array            bool              `json:"array,omitempty"`
	Unique           bool              `json:"unique,omitempty"`
	Index            bool              `json:"index,omitempty"`
	Updatable        *bool             `json:"updatable,omitempty"`
	Values           []string          `json:"values,omitempty"`
	Min              *float64          `json:"min,omitempty"`
	Max              *float64          `json:"max,omitempty"`
	MinLength        *int              `json:"minLength,omitempty"`
	MaxLength        *int              `json:"maxLength,omitempty"`
	Pattern          string            `json:"pattern,omitempty"`
	DynamicDefault   string            `json:"dynamicDefault,omitempty"`
	Default          any               `json:"default,omitempty"`
	Description      string            `json:"description,omitempty"`
	Example          any               `json:"example,omitempty"`
	To               string            `json:"to,omitempty"`
	Parent           bool              `json:"parent,omitempty"`
	Status           []string          `json:"status,omitempty"`
	OnDelete         string            `json:"onDelete,omitempty"`
	OnArchive        string            `json:"onArchive,omitempty"`
}

type Relation struct {
	Forward   bool     `json:"forward,omitempty"`
	Module    string   `json:"module"`
	Via       string   `json:"via"`
	Fields    []string `json:"fields"`
	Effective string   `json:"effective,omitempty"`
	Limit     int      `json:"limit,omitempty"`
}

type QueryPolicy struct {
	Summary      bool              `json:"summary,omitempty"`
	Fields       []string          `json:"fields"`
	Text         []string          `json:"text,omitempty"`
	Saved        map[string]string `json:"saved,omitempty"`
	Scope        map[string]string `json:"scope,omitempty"`
	TimeoutMs    int               `json:"timeoutMs,omitempty"`
	MinimumGroup int               `json:"minimumGroup,omitempty"`
}
type AccessRule struct {
	Name        string            `json:"name"`
	Effect      string            `json:"effect"`
	Actions     []string          `json:"actions"`
	Match       map[string]string `json:"match,omitempty"`
	Claims      map[string]string `json:"claims,omitempty"`
	From        string            `json:"from,omitempty"`
	Until       string            `json:"until,omitempty"`
	Independent bool              `json:"independent,omitempty"`
}
type Spec struct {
	ContextPolicy       *ContextPolicy       `json:"contextPolicy,omitempty"`
	PrivacySubject      string               `json:"privacySubject,omitempty"`
	AuditTrail          bool                 `json:"auditTrail,omitempty"`
	AuditReads          bool                 `json:"auditReads,omitempty"`
	AccessRules         []AccessRule         `json:"accessRules,omitempty"`
	JSONPatch           bool                 `json:"jsonPatch,omitempty"`
	QueryPolicy         *QueryPolicy         `json:"queryPolicy,omitempty"`
	IdempotencySeconds  int                  `json:"idempotencySeconds,omitempty"`
	RequireVersion      bool                 `json:"requireVersion,omitempty"`
	ReplicaReads        bool                 `json:"replicaReads,omitempty"`
	Relations           map[string]Relation  `json:"relations,omitempty"`
	Partitions          int                  `json:"partitions,omitempty"`
	MaterializedSummary bool                 `json:"materializedSummary,omitempty"`
	Scenarios           []RuleScenario       `json:"scenarios,omitempty"`
	RuleLibrary         *RuleLibrary         `json:"ruleLibrary,omitempty"`
	RecordScope         string               `json:"recordScope,omitempty"`
	SoftDelete          bool                 `json:"softDelete,omitempty"`
	Release             *FileRelease         `json:"release,omitempty"`
	Schedule            *DeadlineSchedule    `json:"schedule,omitempty"`
	Portal              *Portal              `json:"portal,omitempty"`
	ExistingTable       *ExistingTable       `json:"existingTable,omitempty"`
	Storage             string               `json:"storage,omitempty"`
	Columns             []string             `json:"columns,omitempty"`
	Validators          map[string]Validator `json:"validators,omitempty"`
	ValidateCreate      bool                 `json:"validateCreate,omitempty"`
	Rules               []Rule               `json:"rules,omitempty"`
	LockPublished       bool                 `json:"lockPublished,omitempty"`
	Files               bool                 `json:"files,omitempty"`
	ExportFields        []string             `json:"exportFields,omitempty"`
	Unarchive           bool                 `json:"unarchive,omitempty"`
	BusinessContext     string               `json:"businessContext,omitempty"`
	Indexes             []Index              `json:"indexes,omitempty"`
	Name                string               `json:"name"`
	Domain              string               `json:"domain,omitempty"`
	Singular            string               `json:"singular,omitempty"`
	Plural              string               `json:"plural,omitempty"`
	BasePath            string               `json:"basePath,omitempty"`
	Description         string               `json:"description,omitempty"`
	Fields              map[string]Field     `json:"fields"`
	Display             Strings              `json:"display,omitempty"`
	Statuses            []string             `json:"statuses,omitempty"`
	InitialStatus       string               `json:"initialStatus,omitempty"`
	Transitions         map[string][]string  `json:"transitions,omitzero"`
	WorkflowPolicy      *WorkflowPolicy      `json:"workflowPolicy,omitempty"`
	ManagedStatuses     []string             `json:"managedStatuses,omitempty"`
	Actions             []string             `json:"actions,omitzero"`
	Permissions         map[string]string    `json:"permissions,omitempty"`
	Bulk                *bool                `json:"bulk,omitempty"`
	CustomActions       map[string]Action    `json:"customActions,omitempty"`
}

// RecordProjection fixes a query's wire names and data scope at compile time.
type RecordProjection struct {
	Filters map[string]string `json:"filters"`
	Columns map[string]string `json:"columns"`
	Limit   int               `json:"limit"`
}

type Action struct {
	ReplaySeconds int               `json:"replaySeconds,omitempty"`
	Boundary      [][]float64       `json:"boundary,omitempty"`
	Projection    *RecordProjection `json:"projection,omitempty"`
	Builtin       string            `json:"builtin,omitempty"`
	ConsentNotice string            `json:"consentNotice,omitempty"`
	Output        map[string]Field  `json:"output,omitempty"`
	Async         bool              `json:"async,omitempty"`
	Name          string            `json:"name,omitempty"`
	Target        string            `json:"target,omitempty"`
	Uses          []string          `json:"uses,omitempty"`
	Transaction   *bool             `json:"transaction,omitempty"`
	Method        string            `json:"method"`
	Path          string            `json:"path"`
	From          Strings           `json:"from,omitempty"`
	To            Strings           `json:"to,omitempty"`
	Set           map[string]any    `json:"set,omitempty"`
	Input         map[string]Field  `json:"input,omitempty"`
	Permission    string            `json:"permission,omitempty"`
	Event         string            `json:"event"`
}

// ReplayWindow returns the opt-in retention for an operation. A record
// command never inherits the generic create/update policy.
func (m Module) ReplayWindow(action string) int {
	if command, ok := m.CustomActions[action]; ok {
		return command.ReplaySeconds
	}
	if action == "create" || action == "update" {
		return m.IdempotencySeconds
	}
	return 0
}

func (m Module) UsesCommandReceipts() bool {
	for _, a := range m.CustomActions {
		if a.ReplaySeconds > 0 {
			return true
		}
	}
	return false
}

type Route struct {
	Method, Path, Action, Permission, Event, Message string
	Bulk                                             bool
}

type Module struct {
	Numbers      []string `json:"numbers,omitempty"`
	Calculations []string `json:"calculations,omitempty"`
	Spec
	Enterprise                    bool `json:"enterprise,omitempty"`
	Key, Entity, ID, Path, Prefix string
	ActorIndexes                  []string `json:"actorIndexes,omitempty"`
	IAM                           bool
	Routes                        []Route
}

func (f Field) Locked() bool {
	return f.Internal || f.InputOnly || f.Immutable || f.Parent || f.Updatable != nil && !*f.Updatable
}

var emailPattern = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]+$`)
var objectIDPattern = regexp.MustCompile(`^[a-fA-F0-9]{24}$`)

// Validation messages are part of the wire contract, including punctuation.
type validationMessage string

func (m validationMessage) Error() string { return string(m) }

func (f Field) Validate(value any) error {
	if value == nil || f.Required && value == "" {
		if f.Required {
			return validationMessage("is required.")
		}
		return nil
	}
	if f.Array {
		list, ok := value.([]any)
		if f.Required && len(list) == 0 {
			return validationMessage("is required.")
		}
		if !ok {
			if f.Type == "ref" {
				return validationMessage("must be a string id.")
			}
			return validationMessage("must be a list.")
		}
		if err := f.validateArray(list); err != nil {
			return err
		}
		f.Array = false
		for i, v := range list {
			if v == nil {
				return fmt.Errorf("null item at %d", i)
			}
			if err := f.Validate(v); err != nil {
				return err
			}
		}
		return nil
	}
	if f.Structured() {
		return f.validateObject(value)
	}
	switch f.Type {
	case "integer", "number":
		n, ok := value.(float64)
		if !ok || math.IsNaN(n) || math.IsInf(n, 0) {
			return validationMessage("must be a number.")
		}
		if f.Type == "integer" && (math.Trunc(n) != n || math.Abs(n) > 9007199254740991) {
			return validationMessage("must be a whole number.")
		}
		if f.Min != nil && n < *f.Min {
			return validationMessage(fmt.Sprintf("must be %v or more.", *f.Min))
		}
		if f.Max != nil && n > *f.Max {
			return validationMessage(fmt.Sprintf("must be %v or less.", *f.Max))
		}
	case "boolean":
		if _, ok := value.(bool); !ok {
			return validationMessage("must be true or false.")
		}
	case "json", "actor", "attachment":
		obj, ok := value.(map[string]any)
		if !ok {
			return fmt.Errorf("expected object")
		}
		if id, _ := obj["userId"].(string); f.Type == "actor" && strings.TrimSpace(id) == "" {
			return fmt.Errorf("expected actor userId")
		}
		if f.Type == "attachment" {
			for _, k := range []string{"attachmentId", "originalName", "storedName", "mimeType", "url"} {
				if s, _ := obj[k].(string); s == "" {
					return fmt.Errorf("expected attachment %s", k)
				}
			}
			if n, ok := obj["size"].(float64); !ok || n < 0 || math.IsNaN(n) || math.IsInf(n, 0) || math.Trunc(n) != n {
				return fmt.Errorf("invalid attachment size")
			}
		}
	default:
		s, ok := value.(string)
		switch f.Type {
		case "decimal", "percentage":
			if err := f.exactValue(value); err != nil {
				return err
			}
		case "enum":
			if !ok || !slices.Contains(f.Values, s) {
				return validationMessage(fmt.Sprintf("must be one of: %s.", strings.Join(f.Values, ", ")))
			}
		case "ref":
			if !ok || strings.TrimSpace(s) == "" {
				return validationMessage("must be a string id.")
			}
		case "objectId":
			if !ok || !objectIDPattern.MatchString(s) {
				return validationMessage("must be a valid identifier.")
			}
		case "date":
			if _, err := time.Parse(time.RFC3339, s); err != nil {
				if _, err = time.Parse(time.DateOnly, s); err != nil {
					return validationMessage("must be a valid date.")
				}
			}
		default:
			if !ok {
				return validationMessage("must be a string.")
			}
			if !f.validFormat(s) {
				return validationMessage("invalid " + f.Type + ".")
			}
			if f.Type == "email" && !emailPattern.MatchString(s) {
				return validationMessage("must be a valid email address.")
			}
		}
		if f.MinLength != nil && utf8.RuneCountInString(strings.TrimSpace(s)) < *f.MinLength {
			return validationMessage(fmt.Sprintf("must be at least %d characters.", *f.MinLength))
		}
		if f.MaxLength != nil && utf8.RuneCountInString(s) > *f.MaxLength {
			return validationMessage(fmt.Sprintf("must be at most %d characters.", *f.MaxLength))
		}
		if f.Pattern != "" {
			if ok, _ := regexp.MatchString(f.Pattern, s); !ok {
				return validationMessage("is not in the expected format.")
			}
		}

	}
	return nil
}

func (f Field) ValidPrecision() bool {
	return f.Precision > 0 && f.Precision <= 38 && f.Scale >= 0 && f.Scale < f.Precision
}
func (f Field) DecimalPattern() string {
	fraction := ""
	if f.Scale > 0 {
		fraction = fmt.Sprintf(`\.[0-9]{%d}`, f.Scale)
	}
	return fmt.Sprintf(`^-?(0|[1-9][0-9]{0,%d})%s$`, f.Precision-f.Scale-1, fraction)
}

// Decode is used only with the compiler-validated, embedded module description.
func Decode(data string) Module {
	var m Module
	if err := json.Unmarshal([]byte(data), &m); err != nil {
		panic(err)
	}
	return m
}

// IndexDirection is an ordered SQL index direction or a text search index.
type IndexDirection int

const TextIndex IndexDirection = 2

func (d *IndexDirection) UnmarshalJSON(b []byte) error {
	switch string(b) {
	case "1":
		*d = 1
	case "-1":
		*d = -1
	case `"text"`:
		*d = TextIndex
	default:
		return fmt.Errorf("invalid index direction")
	}
	return nil
}
func (d IndexDirection) MarshalJSON() ([]byte, error) {
	if d == TextIndex {
		return []byte(`"text"`), nil
	}
	return json.Marshal(int(d))
}

type Index struct {
	order   []string
	Fields  map[string]IndexDirection `json:"fields"`
	Options struct {
		Unique    bool           `json:"unique,omitempty"`
		Name      string         `json:"name,omitempty"`
		Sparse    bool           `json:"sparse,omitempty"`
		Partial   map[string]any `json:"partialFilterExpression,omitempty"`
		Collation *struct {
			Locale   string `json:"locale"`
			Strength int    `json:"strength"`
		} `json:"collation,omitempty"`
	} `json:"options,omitempty"`
}

type Strings []string

func (l *Strings) UnmarshalJSON(b []byte) error {
	if len(b) > 0 && b[0] == '"' {
		var s string
		if err := json.Unmarshal(b, &s); err != nil {
			return err
		}
		*l = Strings{s}
		return nil
	}
	return json.Unmarshal(b, (*[]string)(l))
}

func (f Field) Checked() bool { return f.Type == "ref" && (f.Check == nil || *f.Check) }
func (f Field) Public() bool {
	return !f.Protected() && !f.InputOnly && !f.Internal && len(f.VisibleWhen) == 0
}

// ListFilter identifies scalar fields accepted as equality filters by list.
func (f Field) ListFilter() bool {
	return f.Public() && !f.Array && (f.Filterable == nil || *f.Filterable) && slices.Contains([]string{"string", "boolean", "email", "ref", "enum", "objectId"}, f.Type)
}

// FileAction distinguishes built-ins from pre-existing named custom actions.
func (m Module) FileAction(name string) bool {
	return m.Files && (name == "uploadFile" || name == "downloadFile" || name == "deleteFile" || name == "listFiles")
}
func (m Module) ExportAction(name string) bool { return len(m.ExportFields) > 0 && name == "export" }
