package scaffold

import (
	"fmt"
	"maps"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

var (
	fieldRE  = regexp.MustCompile(`^([A-Za-z][A-Za-z0-9_]*)\s*:\s*([A-Za-z]+)(?:\((.*)\))?(\[\])?(!)?$`)
	ident    = regexp.MustCompile("^[A-Za-z][A-Za-z0-9_]*$")
	types    = strings.Fields("string text email decimal money quantity percentage currency bigInteger uuid ulid dateOnly timeOnly timestamp duration dateRange phone url country address coordinates localizedText geometry file image document polymorphicRef richText secret encrypted object sequence number integer boolean date enum objectId json attachment actor ref")
	standard = strings.Fields("list find create update archive restore delete changeStatus")
)

// Declaration diagnostics retain the casing and punctuation matched by
// existing CLI clients. Internal errors follow Go's usual conventions.
type declarationError string

func (e declarationError) Error() string { return string(e) }

func split(s string) []string {
	if s == "" {
		return nil
	}
	p := strings.Split(s, ",")
	for i := range p {
		p[i] = strings.TrimSpace(p[i])
	}
	return p
}

func parseFields(raw string) (map[string]schema.Field, []string, error) {
	return parseFieldsAt(raw, 0)
}

func parseFieldsAt(raw string, level int) (map[string]schema.Field, []string, error) {
	if level > 8 {
		return nil, nil, fmt.Errorf("at most eight levels of objects are supported")
	}
	fields := map[string]schema.Field{}
	var display []string
	if raw == "" {
		return fields, nil, nil
	}
	start, depth := 0, 0
	for i, c := range raw + "," {
		switch c {
		case '(':
			depth++
		case ')':
			depth--
			if depth < 0 {
				return nil, nil, fmt.Errorf("unbalanced parentheses in fields")
			}
		case ',':
			if depth != 0 {
				continue
			}
			part := strings.TrimSpace(raw[start:i])
			start = i + 1
			m := fieldRE.FindStringSubmatch(part)
			if m == nil {
				return nil, nil, fmt.Errorf("invalid field %q, expected name:type", part)
			}
			name := m[1]
			if _, exists := fields[name]; exists {
				return nil, nil, fmt.Errorf("duplicate field %s", name)
			}
			f := schema.Field{Type: m[2], Required: m[5] != "", Array: m[4] != ""}
			if f.Type != "object" && strings.ContainsAny(m[3], "()") {
				return nil, nil, fmt.Errorf("unexpected nested declaration on %s", name)
			}
			switch f.Type {
			case "object":
				props, _, err := parseFieldsAt(m[3], level+1)
				if err != nil {
					return nil, nil, fmt.Errorf("%s: %w", name, err)
				}
				if len(props) == 0 {
					return nil, nil, fmt.Errorf("%s requires object properties", name)
				}
				f.Properties = props
			case "sequence":
				n := &schema.Numbering{Format: "{number}", Start: 1}
				for _, option := range split(m[3]) {
					key, value, named := strings.Cut(option, ":")
					switch {
					case key == "gapless" && !named && !n.Gapless:
						n.Gapless = true
					case key == "reserveUntil" && ident.MatchString(value) && n.ReserveUntil == "":
						n.ReserveUntil = value
					case key == "voidOn" && ident.MatchString(value) && n.VoidOn == "":
						n.VoidOn = value
					default:
						return nil, nil, fmt.Errorf("invalid or duplicate sequence option %q", option)
					}
				}
				f.Numbering = n
			case "polymorphicRef":
				f.Targets = split(m[3])
			case "decimal", "quantity", "money", "percentage":
				parts := split(m[3])
				if len(parts) != 2 {
					return nil, nil, fmt.Errorf("expected decimal(precision,scale)")
				}
				p, e1 := strconv.Atoi(parts[0])
				s, e2 := strconv.Atoi(parts[1])
				f.Precision, f.Scale = p, s
				if e1 != nil || e2 != nil || !f.ValidPrecision() {
					return nil, nil, fmt.Errorf("invalid decimal precision or scale")
				}
			case "enum":
				f.Values = split(m[3])
			case "objectId":
				f.Ref = strings.TrimSpace(m[3])
			case "ref":
				f.To = strings.TrimSpace(m[3])
			default:
				if m[3] != "" {
					return nil, nil, fmt.Errorf("unexpected argument for %s", name)
				}
			}
			if !slices.Contains(types, f.Type) {
				return nil, nil, declarationError(fmt.Sprintf("Unknown field type %q on %q", f.Type, name))
			}
			if f.Type == "enum" && len(f.Values) == 0 {
				return nil, nil, fmt.Errorf("field %q is an enum but lists no values", name)
			}
			if display == nil && f.Required && displayable(f) {
				display = []string{name}
			}
			fields[name] = f
		}
	}
	if depth != 0 {
		return nil, nil, fmt.Errorf("unbalanced parentheses in fields")
	}
	return fields, display, nil
}

func displayable(f schema.Field) bool {
	return f.Public() && !f.Array && (f.Type == "string" || f.Type == "text" || f.Type == "email")
}

func canExport(f schema.Field) bool {
	return f.Public() && !f.Structured() && (f.InList == nil || *f.InList) && !f.Array &&
		f.Type != "actor" && f.Type != "json" && f.Type != "attachment"
}

func referenceOptions(f schema.Field) error {
	switch {
	case f.To == "":
		return fmt.Errorf("ref requires \"to\"")
	case !moduleRE.MatchString(f.To):
		return fmt.Errorf("to %q is not a module path", f.To)
	case f.InputOnly:
		return fmt.Errorf("inputOnly is not allowed on a ref")
	case f.Array && f.Mode != "":
		return fmt.Errorf("mode %q is not allowed on an array ref", f.Mode)
	case f.Array && len(f.Copy) > 0:
		return declarationError("copy is not allowed on an array ref.")
	case f.Mode != "" && len(f.Copy) == 0:
		return fmt.Errorf("mode requires copy")
	case f.Mode != "" && f.Mode != "sync" && f.Mode != "snapshot":
		return fmt.Errorf("unknown copy mode %q", f.Mode)
	case f.Status != nil && len(f.Status) == 0:
		return fmt.Errorf("status must be a non-empty array")
	case !f.Checked() && (len(f.Status) > 0 || f.Within != "" || len(f.Copy) > 0):
		return fmt.Errorf("check: false cannot be combined with status, within or copy")
	}
	for _, op := range []struct{ name, value string }{{"onDelete", f.OnDelete}, {"onArchive", f.OnArchive}} {
		if op.name == "onDelete" && (op.value == "cascade" && f.AuthorizeLink || op.value == "unlink") {
			if f.Array || !f.Checked() || !f.Public() || op.value == "unlink" && (f.Required || f.Locked()) {
				return fmt.Errorf("invalid dependent action")
			}
			continue
		}
		if !slices.Contains([]string{"", "restrict", "allow"}, op.value) {
			return fmt.Errorf(`%s must be "restrict" or "allow"`, op.name)
		}
	}
	return nil
}

func fieldCheck(name, id string, f schema.Field) error {
	if !ident.MatchString(name) {
		return fmt.Errorf("invalid field name %q", name)
	}
	if f.ExactMatch && f.Type != "encrypted" {
		return fmt.Errorf("exactMatch requires an encrypted field")
	}
	if f.Classification != "" || f.ReadPermission != "" || f.WritePermission != "" || f.Mask != "" {
		if !slices.Contains([]string{"pii", "confidential", "restricted"}, f.Classification) || f.Type != "string" && f.Type != "email" && f.Type != "phone" || !slices.Contains([]string{"", "last4", "redact"}, f.Mask) || strings.TrimSpace(f.WritePermission) == "" || f.ReadPermission == "*" || f.WritePermission == "*" || f.Computed != nil || f.Numbering != nil {
			return fmt.Errorf("invalid restricted field %s", name)
		}
	}
	if f.ExternalContract != "" && (f.Type != "string" || f.Array || !f.Public() || f.Computed != nil || !regexp.MustCompile(`^[a-z][a-z0-9-]{0,62}\.[a-z][a-z0-9-]{0,62}\.v[1-9][0-9]{0,5}$`).MatchString(f.ExternalContract)) {
		return fmt.Errorf("invalid external reference contract")
	}
	if schema.ReservedField(name, id) {
		return fmt.Errorf("field %q is reserved or provided by the framework", name)
	}
	if f.Internal && f.InputOnly {
		return fmt.Errorf("field %q cannot be both internal and inputOnly", name)
	}
	if (f.Internal || f.InputOnly) && f.Updatable != nil && !*f.Updatable {
		option := "internal"
		if f.InputOnly {
			option = "inputOnly"
		}
		return fmt.Errorf("field %q cannot combine updatable: false with %s", name, option)
	}
	if f.Parent && f.Updatable != nil && *f.Updatable {
		return declarationError(fmt.Sprintf("Field %q: parent fields cannot be updatable", name))
	}
	if !slices.Contains(types, f.Type) {
		return fmt.Errorf("%s: unknown type %q", name, f.Type)
	}
	if err := validateOptions(name, f); err != nil {
		return err
	}
	if f.Type == "enum" && (len(f.Values) == 0 || slices.Contains(f.Values, "")) {
		return fmt.Errorf("%s: enum needs values", name)
	}
	if f.Type == "ref" {
		if err := referenceOptions(f); err != nil {
			return fmt.Errorf("field %q: %w", name, err)
		}
	} else if f.Within != "" || len(f.Copy) > 0 || f.Check != nil || f.Mode != "" || f.To != "" || f.Parent || f.OnDelete != "" || f.OnArchive != "" || len(f.Status) > 0 {
		return fmt.Errorf("%s: reference options are only valid on ref fields", name)
	}
	if _, err := regexp.Compile(f.Pattern); err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	if f.Min != nil && f.Max != nil && *f.Min > *f.Max || f.MinLength != nil && *f.MinLength < 0 || f.MaxLength != nil && (*f.MaxLength < 0 || f.MinLength != nil && *f.MinLength > *f.MaxLength) {
		return fmt.Errorf("%s: invalid bounds", name)
	}
	if f.Default != nil {
		if err := f.Validate(f.Default); err != nil {
			return fmt.Errorf("%s default %w", name, err)
		}
	}
	return nil
}

func compile(key string, s schema.Spec, modules map[string]schema.Module) (schema.Module, error) {
	if s.IdempotencySeconds < 0 || s.IdempotencySeconds > 2592000 {
		return schema.Module{}, fmt.Errorf("invalid receipt retention")
	}
	s.Fields = maps.Clone(s.Fields)
	s.CustomActions = maps.Clone(s.CustomActions)
	m := schema.Module{Spec: s, Key: key}
	if s.Name == "vendor" || s.Name == "testdata" {
		return m, fmt.Errorf("%s is reserved by Go, choose another module name", s.Name)
	}
	if !nameRE.MatchString(s.Name) || !moduleRE.MatchString(key) {
		return m, fmt.Errorf("name must match module directory %s", key)
	}
	for _, v := range []string{s.Singular, s.Plural, s.Domain, s.BasePath} {
		if v != "" && !pathRE.MatchString(v) {
			return m, fmt.Errorf("invalid name or base path %q", v)
		}
	}
	entity, plural, prefix := names(s.Name, s.Singular, s.Plural)
	if entity == camel(words(plural)) {
		return m, fmt.Errorf("singular and plural are both %s; pass --singular %sMember or --plural %sMembers", strings.ToUpper(entity[:1])+entity[1:], entity, entity)
	}
	m.Entity = entity
	m.Plural = camel(words(plural))
	if m.Description == "" {
		m.Description = "Manages the lifecycle of " + m.Plural + " in the system."
	}
	m.ID = entity + "Id"
	if s.Domain != "" {
		_, _, domain := names(s.Domain, "", "")
		if domain != prefix {
			prefix = domain + "_" + prefix
		}
	}
	m.Prefix = prefix
	if m.BasePath == "" {
		m.BasePath = plural
	}
	m.Path = "/api/v1/" + m.BasePath
	hasParent := false
	for name, f := range s.Fields {
		if !f.Parent {
			continue
		}
		if hasParent {
			return m, fmt.Errorf("at most one field may declare parent: true")
		}
		hasParent = true
		if f.Type != "string" && f.Type != "ref" {
			return m, declarationError(fmt.Sprintf("field %q: parent must be a string or ref field.", name))
		}
	}
	parent := path.Dir(key)
	if parent != "." {
		p, found := modules[parent]
		if !found {
			return m, fmt.Errorf("missing parent %s", parent)
		}
		m.Path = p.Path + "/" + m.BasePath
		f := s.Fields[p.Entity]
		if f.Parent && f.Type == "string" {
			f.Type = "ref"
			f.To = parent
			f.Required = true
			s.Fields[p.Entity] = f
		}
		if !f.Parent || !f.Checked() || f.Array || f.To != parent {
			return m, fmt.Errorf("expected parent ref %s to %s. Review the upgrade guide for manual parent declaration and backfill", p.Entity, parent)
		}
	}
	// Copied field types are known only after all modules are linked.
	if len(m.FormulaReferences()) == 0 {
		order, err := m.DerivedOrder()
		if err != nil {
			return m, err
		}
		m.Calculations = order
	}
	for _, key := range slices.Sorted(maps.Keys(m.Fields)) {
		if m.Fields[key].Numbering != nil {
			m.Numbers = append(m.Numbers, key)
		}
	}
	for key, f := range m.Fields {
		if f.Numbering != nil || f.Computed != nil {
			f.Internal = true
			f.Immutable = true
			m.Fields[key] = f
		}
	}
	if err := validateRules(m); err != nil {
		return m, err
	}
	copied := map[string]bool{}
	for _, k := range slices.Sorted(maps.Keys(s.Fields)) {
		f := s.Fields[k]
		if f.AuthorizeLink || f.OneToOne || f.HierarchyDepth != 0 {
			if !f.Checked() || f.Type != "ref" || f.Array && (f.OneToOne || f.HierarchyDepth != 0) || f.HierarchyDepth < 0 || f.HierarchyDepth > 64 || f.HierarchyDepth != 0 && (f.To != key || f.OnDelete == "allow" || f.Required) {
				return m, fmt.Errorf("invalid relationship options for %s", k)
			}
			if f.OneToOne {
				f.Unique = true
			}
			if f.HierarchyDepth > 0 {
				f.AuthorizeLink = true
			}
			m.Fields[k] = f
		}
		if err := fieldCheck(k, m.ID, f); err != nil {
			return m, err
		}
		if f.Within != "" && (s.Fields[f.Within].Type != "ref" || f.Within == k) {
			return m, fmt.Errorf("within %q must name another single ref field", f.Within)
		}
		for local := range f.Copy {
			if _, exists := s.Fields[local]; exists {
				return m, fmt.Errorf("field %q: copy %q collides with a declared field", k, local)
			}
			if copied[local] {
				return m, fmt.Errorf("field %q: copy %q collides with another ref's copy", k, local)
			}
			if !ident.MatchString(local) {
				return m, declarationError(fmt.Sprintf("field %q: copy %q is not a valid field name.", k, local))
			}
			if err := fieldCheck(local, m.ID, schema.Field{Type: "string"}); err != nil {
				return m, fmt.Errorf("field %q: copy %q: %w", k, local, err)
			}
			copied[local] = true
		}
		if f.Parent && (parent == "." || k != modules[parent].Entity) {
			return m, fmt.Errorf("invalid parent %s", k)
		}
		if len(m.Display) == 0 && f.Required && displayable(f) {
			m.Display = []string{k}
		}
	}
	if len(m.Display) == 0 {
		m.Display = []string{m.ID}
	}
	for _, k := range m.Display {
		if k != m.ID && !displayable(s.Fields[k]) {
			return m, fmt.Errorf("display names %q, which is not a declared string, text or email field", k)
		}
	}
	for i, status := range m.Statuses {
		if !ident.MatchString(status) || slices.Contains(m.Statuses[:i], status) {
			return m, fmt.Errorf("invalid or repeated status %q", status)
		}
	}
	if m.InitialStatus == "" && len(m.Statuses) > 0 {
		m.InitialStatus = m.Statuses[0]
	}
	if m.InitialStatus == "archived" && (m.Actions == nil || slices.Contains(m.Actions, "archive")) {
		return m, fmt.Errorf("cannot start archived")
	}
	checkStatus := func(v string) error {
		if !slices.Contains(m.Statuses, v) {
			return fmt.Errorf("%q is not in statuses", v)
		}
		return nil
	}
	if m.InitialStatus != "" {
		if err := checkStatus(m.InitialStatus); err != nil {
			return m, fmt.Errorf("initialStatus %q is not listed in statuses", m.InitialStatus)
		}
	}
	// An empty declaration is unconstrained. Once a graph exists, any
	// omitted status is terminal, including for custom actions.
	if len(s.Transitions) == 0 {
		m.Transitions = nil
	} else {
		m.Transitions = maps.Clone(s.Transitions)
		for _, state := range m.Statuses {
			if m.Transitions[state] == nil {
				m.Transitions[state] = []string{}
			}
		}
	}
	for from, targets := range m.Transitions {
		if err := checkStatus(from); err != nil {
			return m, err
		}
		for _, v := range targets {
			if err := checkStatus(v); err != nil {
				return m, err
			}
		}
	}
	for _, v := range m.ManagedStatuses {
		if len(m.Statuses) == 0 {
			return m, fmt.Errorf("managedStatuses requires statuses")
		}
		if err := checkStatus(v); err != nil {
			return m, fmt.Errorf("managedStatuses names %q, which is not in statuses", v)
		}
	}
	if s.Actions == nil {
		m.Actions = standard
		if len(m.Statuses) == 0 {
			m.Actions = standard[:len(standard)-1]
		}
	}
	for i, a := range m.Actions {
		if a == "changeStatus" && len(m.Statuses) == 0 {
			return m, fmt.Errorf("changeStatus requires statuses")
		}
		if !slices.Contains(standard, a) || slices.Contains(m.Actions[:i], a) {
			return m, fmt.Errorf("invalid action %s", a)
		}
	}
	if m.SoftDelete && !m.SupportsTrash() {
		return m, fmt.Errorf("softDelete requires a top-level business module without managed transitions or an archived status with read, archive and restore routes and no managed numbers, custom policies or custom storage")
	}
	record := "/{" + m.ID + "}"
	add := func(a, method, suffix, perm, event string, bulk bool) {
		if event != "" {
			event = prefix + "_" + event
		}
		if p := s.Permissions[perm]; p != "" {
			perm = p
		} else {
			perm = entity + ":" + perm
		}
		m.Routes = append(m.Routes, schema.Route{Method: method, Path: m.Path + suffix, Permission: perm, Action: a, Event: event, Bulk: bulk})
	}
	if m.PrivacySubject != "" {
		field, ok := m.Fields[m.PrivacySubject]
		if !ok || !field.Immutable || !field.Required || field.Array || field.Type != "string" || field.InputOnly || field.Computed != nil || !slices.Contains(m.Actions, "find") || m.IAM {
			return m, fmt.Errorf("privacySubject requires an immutable required string and find")
		}
		for _, key := range []string{"privacyRequest", "privacyReview", "consent"} {
			if _, exists := m.CustomActions[key]; exists {
				return m, fmt.Errorf("reserved privacy action")
			}
		}
		add("privacyRequest", "POST", record+"/privacy/requests", "privacyRequest", "PRIVACY_REQUESTED", false)
		add("privacyReview", "POST", record+"/privacy/decisions", "privacyReview", "PRIVACY_REVIEWED", false)
		add("consent", "POST", record+"/privacy/consent", "consent", "CONSENT_CHANGED", false)
	}
	if m.AuditTrail {
		if m.IAM || !slices.Contains(m.Actions, "find") {
			return m, fmt.Errorf("record history requires find")
		}
		for _, k := range []string{"auditHistory", "auditExport"} {
			if _, exists := m.CustomActions[k]; exists {
				return m, fmt.Errorf("reserved audit action")
			}
		}
		add("auditHistory", "GET", record+"/audit", "audit", "AUDIT_READ", false)
		add("auditExport", "GET", record+"/audit/export", "auditExport", "AUDIT_EXPORTED", false)
	}
	rules := map[string]bool{}
	for _, rule := range m.AccessRules {
		if m.IAM || !ident.MatchString(rule.Name) || rules[rule.Name] || len(rule.Actions) == 0 || rule.Effect != "allow" && rule.Effect != "deny" {
			return m, fmt.Errorf("invalid access rule %s", rule.Name)
		}
		rules[rule.Name] = true
		for _, date := range []string{rule.From, rule.Until} {
			if date != "" {
				if _, err := time.Parse(time.RFC3339, date); err != nil {
					return m, fmt.Errorf("invalid access interval")
				}
			}
		}
		for k, v := range rule.Match {
			f, ok := m.Fields[k]
			if !ok || !f.Public() || !ident.MatchString(v) || f.Type != "ref" && f.Type != "string" {
				return m, fmt.Errorf("invalid access match %s", k)
			}
		}
		for k, v := range rule.Claims {
			if !ident.MatchString(k) || strings.TrimSpace(v) == "" {
				return m, fmt.Errorf("invalid access claim")
			}
		}
	}
	if p := m.QueryPolicy; p != nil {
		if p.Summary {
			if !slices.Contains(m.Actions, "list") || !slices.Contains(m.Actions, "find") {
				return m, fmt.Errorf("summary needs list and find")
			}
			if _, ok := m.CustomActions["summary"]; ok {
				return m, fmt.Errorf("summary action collision")
			}
			add("summary", "GET", "/summary", "summary", "", false)
		}
		if m.IAM || len(p.Fields) == 0 || p.MinimumGroup < 0 || p.TimeoutMs < 0 || p.TimeoutMs > 30000 {
			return m, fmt.Errorf("invalid query policy")
		}
		for i, k := range p.Fields {
			f, ok := m.Fields[k]
			if !ok || !f.Public() || f.InList != nil && !*f.InList || f.Computed != nil && f.Computed.Virtual || slices.Contains(p.Fields[:i], k) {
				return m, fmt.Errorf("unsupported query field %s", k)
			}
		}
		for _, k := range p.Text {
			f := m.Fields[k]
			if !slices.Contains(p.Fields, k) || f.Array || f.Type != "string" && f.Type != "text" {
				return m, fmt.Errorf("invalid text field %s", k)
			}
		}
		for k, claim := range p.Scope {
			if !m.Fields[k].ListFilter() || !slices.Contains([]string{"userId", "tenantId", "purpose"}, claim) {
				return m, fmt.Errorf("invalid query scope")
			}
		}
	}
	if slices.Contains(m.Actions, "list") {
		add("list", "GET", "", "read", "", false)
	}
	if slices.Contains(m.Actions, "find") {
		add("find", "GET", record, "read", "", false)
	}
	if slices.Contains(m.Actions, "find") || slices.Contains(m.Actions, "list") {
		add("lookup", "GET", "/lookup", "read", "", false)
	}
	for _, op := range []struct{ name, method, suffix, event string }{
		{"create", "POST", "", "CREATED"}, {"update", "PATCH", "", "UPDATED"}, {"archive", "PATCH", "/archive", "ARCHIVED"},
		{"restore", "PATCH", "/restore", "RESTORED"}, {"changeStatus", "PATCH", "/status", "STATUS_CHANGED"}, {"delete", "DELETE", "", "DELETED"},
	} {
		if !slices.Contains(m.Actions, op.name) {
			continue
		}
		suffix := record + op.suffix
		if op.name == "create" {
			suffix = ""
		}
		add(op.name, op.method, suffix, op.name, op.event, false)
		if op.name != "changeStatus" && (s.Bulk == nil || *s.Bulk) {
			event := op.event
			if op.name == "create" {
				event = "BULK_" + event
			}
			add(op.name, op.method, "/bulk"+op.suffix, op.name, event, true)
		}
	}
	if m.ValidateCreate {
		if !slices.Contains(m.Actions, "create") {
			return m, fmt.Errorf("validateCreate requires create")
		}
		add("validateCreate", "POST", "/validate", "create", "CREATED", false)
	}
	if m.Unarchive {
		if !slices.Contains(m.Actions, "restore") {
			return m, fmt.Errorf("unarchive requires restore")
		}
		add("unarchive", "PATCH", record+"/unarchive", "restore", "RESTORED", false)
	}
	if m.Files {
		if !slices.Contains(m.Actions, "find") {
			return m, fmt.Errorf("files requires find")
		}
		add("uploadFile", "POST", record+"/files", "uploadFile", "FILE_UPLOADED", false)
		add("listFiles", "GET", record+"/files", "listFiles", "FILES_LISTED", false)
		add("downloadFile", "GET", record+"/files/{attachmentKey}", "downloadFile", "FILE_DOWNLOADED", false)
		add("deleteFile", "DELETE", record+"/files/{attachmentKey}", "deleteFile", "FILE_DELETED", false)
	}
	if len(m.ExportFields) > 0 {
		if !slices.Contains(m.Actions, "list") {
			return m, fmt.Errorf("exportFields requires list")
		}
		for i, key := range m.ExportFields {
			f, ok := m.Fields[key]
			if !ok || !canExport(f) || slices.Contains(m.ExportFields[:i], key) {
				return m, fmt.Errorf("invalid or repeated export field %q", key)
			}
		}
		add("export", "GET", "/export", "export", "EXPORTED", false)
	}
	for _, route := range m.Routes {
		if _, clash := m.CustomActions[route.Action]; clash && !slices.Contains(standard, route.Action) && route.Action != "lookup" {
			return m, fmt.Errorf("custom action conflicts with %s", route.Action)
		}
	}
	if err := compileActions(&m, record, add, checkStatus); err != nil {
		return m, err
	}
	if err := m.ValidateContextPolicy(); err != nil {
		return m, err
	}
	if err := m.ValidateWorkflow(); err != nil {
		return m, err
	}
	for i, r := range m.Routes {
		m.Routes[i].Message = successMessage(m, r, camel(words(plural)))
	}
	return m, nil
}

func successMessage(m schema.Module, r schema.Route, plural string) string {
	name := m.Entity
	if r.Bulk || r.Action == "list" || r.Action == "lookup" {
		name = plural
	}
	name = strings.ToUpper(name[:1]) + name[1:]
	switch r.Action {
	case "lookup":
		return name + " lookup completed."
	case "list", "find":
		return name + " retrieved successfully."
	case "delete":
		return name + " permanently deleted."
	case "changeStatus":
		return name + " status changed successfully."
	case "create", "update", "archive", "restore":
		return name + " " + r.Action + "d successfully."
	default:
		return name + " " + r.Action + " completed."
	}
}
