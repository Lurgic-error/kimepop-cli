package scaffold

import (
	"fmt"
	"maps"
	"path"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type object = map[string]any

func fieldSchema(f schema.Field) object {
	doc := object{"type": "string"}
	switch f.Type {
	case "boolean", "integer", "number":
		doc["type"] = f.Type
	case "decimal", "percentage":
		doc["format"] = "decimal"
		doc["pattern"] = f.DecimalPattern()
		doc["x-precision"] = f.Precision
		doc["x-scale"] = f.Scale
	case "dateOnly":
		doc["format"] = "date"
	case "timeOnly":
		doc["format"] = "time"
	case "uuid":
		doc["format"] = "uuid"
	case "date", "timestamp":
		doc["format"] = "date-time"
	case "email":
		doc["format"] = "email"
	case "enum":
		doc["enum"] = f.Values
	case "json", "actor", "attachment":
		doc["type"] = "object"
	case "ref":
		doc["x-kimepop-ref"] = f.To
		entity, _, _ := names(path.Base(f.To), "", "")
		article := "a"
		if entity != "" && strings.ContainsAny(entity[:1], "aeiouAEIOU") {
			article = "an"
		}
		doc["description"] = entity + "Id of " + article + " " + entity
	}
	if f.Structured() {
		doc = structuredSchema(f)
	}
	if f.MinExact != "" {
		doc["x-minimum"] = f.MinExact
	}
	if f.MaxExact != "" {
		doc["x-maximum"] = f.MaxExact
	}
	if f.Min != nil {
		doc["minimum"] = *f.Min
	}
	if f.Max != nil {
		doc["maximum"] = *f.Max
	}
	if f.MinLength != nil {
		doc["minLength"] = *f.MinLength
	}
	if f.MaxLength != nil {
		doc["maxLength"] = *f.MaxLength
	}
	if f.Pattern != "" {
		doc["pattern"] = f.Pattern
	}
	if f.Description != "" {
		doc["description"] = f.Description
	}
	_, listExample := f.Example.([]any)
	if f.Type != "ref" && f.Example != nil && !listExample {
		doc["example"] = f.Example
	}
	if f.Array {
		doc = object{"type": "array", "items": doc}
		if f.MinItems != nil {
			doc["minItems"] = *f.MinItems
		}
		if f.MaxItems != nil {
			doc["maxItems"] = *f.MaxItems
		}
		if f.UniqueItems {
			doc["uniqueItems"] = true
		}
	}
	if f.Type != "ref" && listExample {
		doc["example"] = f.Example
	}
	if f.InputOnly || f.Protected() {
		doc["writeOnly"] = true
	}
	if f.Internal {
		doc["readOnly"] = true
	}
	if f.Default != nil {
		doc["default"] = f.Default
	}
	return doc
}

func reviewerCommandSchema(m schema.Module, status object) object {
	var destinations []string
	for _, g := range m.WorkflowPolicy.Guards {
		if g.ClaimMinutes > 0 && !slices.Contains(destinations, g.To) {
			destinations = append(destinations, g.To)
		}
	}
	status["title"] = "Change status or cast one vote"
	descriptionText, _ := status["description"].(string)
	status["description"] = strings.TrimSpace(descriptionText + " Use the current record version. A vote on a routed step requires an active assignment and the original reviewer permissions.")
	status["required"] = []string{"status", "version"}
	actions := []string{"request", "assign", "reassign", "decline", "release"}
	description := "A qualified reviewer requests a vote. A separate coordinator needs workflow:assign for the other actions. Use a non-sensitive case reference. No vote is recorded."
	if m.HasReviewerDelegation() {
		actions = append(actions, "delegate", "approveDelegation", "reclaim", "revokeDelegation")
		description = "A qualified reviewer requests a vote. On steps with delegation, only the holder can delegate to the pending applicant or reclaim the vote. A separate coordinator with workflow:assign must approve a delegation and can revoke it. The applicant needs their own permissions. Use a non-sensitive case reference. No vote is recorded."
	}
	task := object{
		"type": "object", "additionalProperties": false, "required": []string{"action", "to"},
		"properties": object{
			"action": object{"type": "string", "enum": actions},
			"to":     object{"type": "string", "enum": destinations},
		},
	}
	route := object{
		"title":       "Route a review",
		"description": description,
		"type":        "object", "additionalProperties": false, "required": []string{"reviewTask", "reason", "version"},
		"properties": object{
			"reviewTask": task,
			"reason":     object{"type": "string", "pattern": "^[a-zA-Z0-9][a-zA-Z0-9_./-]{2,79}$", "example": "Case.47"},
			"version":    object{"type": "integer", "minimum": 1},
		},
	}
	return object{"oneOf": []object{status, route}}
}

func bodySchema(m schema.Module, r schema.Route) object {
	if m.PrivacySubject != "" {
		str := object{"type": "string"}
		body := func(props object, required ...string) object {
			return object{"type": "object", "properties": props, "required": required, "additionalProperties": false}
		}
		switch r.Action {
		case "privacyRequest":
			return body(object{"kind": object{"type": "string", "enum": []string{"access", "correction", "erasure"}}, "reference": str, "field": str}, "kind", "reference")
		case "privacyReview":
			return body(object{"decision": object{"type": "string", "enum": []string{"approve", "reject"}}, "reference": str, "requestId": str}, "requestId", "decision", "reference")
		case "consent":
			return body(object{"decision": object{"type": "string", "enum": []string{"grant", "withdraw"}}, "notice": str, "version": object{"type": "integer", "minimum": 0}}, "decision", "notice", "version")
		}
	}
	props := object{}
	var required []string
	fields := m.Fields
	a, custom := m.CustomActions[r.Action]
	if custom {
		fields = a.Input
	}
	if custom || r.Action == "update" || r.Action == "create" {
		for _, name := range slices.Sorted(maps.Keys(fields)) {
			f := fields[name]
			if f.Internal || r.Action == "update" && f.Locked() {
				continue
			}
			props[name] = fieldSchema(withExample(name, f))
			if r.Action != "update" && f.Required && f.Default == nil && f.DynamicDefault == "" {
				required = append(required, name)
			}
		}
	} else {
		props["reason"] = object{"type": "string"}
		if r.Action == "archive" || r.Action == "delete" || m.Files && r.Action == "deleteFile" {
			required = append(required, "reason")
		}
		if r.Action == "changeStatus" {
			props["status"] = object{"type": "string", "enum": m.Statuses}
			required = append(required, "status")
		}
	}
	if !(m.Files && r.Action == "deleteFile") && r.Action != "create" && (!custom || a.Target == "record") {
		props["version"] = object{"type": "integer", "minimum": 1}
		if r.Bulk {
			props[m.ID] = object{"type": "string"}
			required = append(required, m.ID)
		}
	}
	body := object{"type": "object", "properties": props, "additionalProperties": false}
	if r.Action == "changeStatus" && !r.Bulk && m.HasLifecycleDecisions() {
		var decisions []object
		for _, g := range m.WorkflowPolicy.Guards {
			if g.Decision != "" {
				edge := object{"from": g.From, "to": g.To, "decision": g.Decision}
				if g.AuditEvent != "" {
					edge["auditEvent"] = g.AuditEvent
				}
				decisions = append(decisions, edge)
			}
		}
		body["description"] = "For a named decision, send the destination status, the current record version and a non-sensitive case reference as reason. Withdrawal and resubmission require the creator. Rejection, cancellation and reopening require an independent person."
		body["x-kimepop-decisions"] = decisions
		if m.HasCompensation() {
			body["description"] = body["description"].(string) + " Three different reviewers perform a step, report a confirmed failure and compensate the local status. Each action checks the current receipt. Remote transactions are outside this workflow."
		}
		props["reason"] = object{"type": "string", "example": "Case.47"}
	}
	if r.Action == "changeStatus" && !r.Bulk && m.HasReviewerClaims() {
		return reviewerCommandSchema(m, body)
	}
	if len(required) > 0 {
		body["required"] = required
	}
	if r.Action == "archive" && !r.Bulk && m.SoftDelete {
		trash := object{
			"type": "object", "title": "Move to trash", "additionalProperties": false,
			"required":   []string{"trashReason", "version"},
			"properties": object{"trashReason": object{"type": "string", "minLength": 1}, "version": props["version"]},
		}
		return object{"oneOf": []object{body, trash}}
	}
	if r.Bulk {
		list := object{"type": "array", "items": body, "minItems": 1, "maxItems": 100}
		fields := object{"items": list}
		needs := []string{"items"}
		if r.Action != "create" && r.Action != "update" {
			fields = object{"ids": object{"type": "array", "items": object{"type": "string"}, "minItems": 1, "maxItems": 100}}
			needs = []string{"ids"}
			if r.Action != "restore" {
				fields["reason"] = object{"type": "string"}
				needs = append(needs, "reason")
			}
		}
		return object{"oneOf": []object{{"type": "object", "properties": fields, "required": needs}, list}}
	}
	return body
}

func operationID(m schema.Module, r schema.Route) string {
	if a, ok := m.CustomActions[r.Action]; ok {
		return a.Name
	}
	entity := m.Entity
	if r.Bulk || r.Action == "lookup" || r.Action == "list" {
		_, many, _ := names(m.Name, m.Singular, m.Plural)
		entity = camel(words(many))
	}
	entity = strings.ToUpper(entity[:1]) + entity[1:]
	if r.Action == "changeStatus" {
		return "change" + entity + "Status"
	}
	return r.Action + entity
}

func (p project) docs() ([]byte, []byte) {
	paths := map[string]object{}
	tags := []object{}
	schemas := p.schemas()
	var md strings.Builder
	fmt.Fprintf(&md, "# %s API\n\nGenerated by kimepop-go. Change the module specs and run `kimepop-go generate`.\n", p.Name)
	for _, key := range slices.Sorted(maps.Keys(p.modules)) {
		m := p.modules[key]
		tags = append(tags, object{"name": key, "description": m.Description})
		fmt.Fprintf(&md, "\n## %s\n\nID field `%s`. Display fields %s.\n\n", key, m.ID, strings.Join(m.Display, ", "))
		if len(m.Statuses) > 0 {
			fmt.Fprintf(&md, "Initial status `%s`. Statuses %s.\n\n", m.InitialStatus, strings.Join(m.Statuses, ", "))
		}
		md.WriteString("| Field | Type | Required | Updatable | Reference |\n|---|---|---|---|---|\n")
		for _, k := range slices.Sorted(maps.Keys(m.Fields)) {
			f := m.Fields[k]
			if m.IAM && (k == "passwordHash" || k == "refreshTokenHash") {
				continue
			}
			kind := f.Type
			if f.InputOnly {
				kind += " (request-only)"
			}
			if f.Array {
				kind += "[]"
			}
			fmt.Fprintf(&md, "| %s | %s | %t | %t | %s |\n", k, kind, f.Required, !f.Locked(), f.To)
		}
		writeUsage(&md, m)
		p.relationships(&md, m)
		md.WriteString("\n| Method | Path | Permission | Event |\n|---|---|---|---|\n")
		for _, r := range m.Routes {
			fmt.Fprintf(&md, "| %s | `%s` | %s | %s |\n", r.Method, r.Path, r.Permission, r.Event)
			if paths[r.Path] == nil {
				paths[r.Path] = object{}
			}
			code := "200"
			if r.Action == "create" || m.Files && r.Action == "uploadFile" {
				code = "201"
			}
			op := object{"operationId": operationID(m, r), "tags": []string{key}, "summary": r.Action, "x-permission": r.Permission, "responses": object{code: object{"description": "Success"}, "default": object{"description": "Error"}}}
			if action, custom := m.CustomActions[r.Action]; !custom || action.Target == "record" {
				data := object{"$ref": "#/components/schemas/" + m.Entity}
				if r.Action == "lookup" {
					data = object{"type": "object", "properties": object{"id": object{"type": "string"}, "label": object{"type": "string"}, "status": object{"type": "string"}, "isArchived": object{"type": "boolean"}}}
				}
				if r.Action == "summary" && m.QueryPolicy != nil && m.QueryPolicy.Summary {
					data = object{"type": "array", "items": object{"type": "object"}}
				}
				if r.Action == "delete" {
					data = object{"type": "object", "properties": object{"deleted": object{"type": "boolean"}, "deletedCount": object{"type": "integer"}}}
				} else if r.Bulk || r.Action == "list" || r.Action == "lookup" {
					data = object{"type": "array", "items": data}
				}
				meta := object{"type": "object"}
				envelope := object{"type": "object", "properties": object{"success": object{"type": "boolean"}, "message": object{"type": "string"}, "data": data, "meta": meta}}
				success := object{"description": "Success", "content": object{"application/json": object{"schema": envelope}}}
				if r.Action == "list" {
					meta["required"] = []string{"page", "limit", "hasNext", "hasPrev"}
					meta["properties"] = object{
						"page": object{"type": "integer", "minimum": 1}, "limit": object{"type": "integer", "minimum": 1, "maximum": 100},
						"hasNext": object{"type": "boolean"}, "hasPrev": object{"type": "boolean"},
						"total": object{"type": "integer", "minimum": 0}, "pages": object{"type": "integer", "minimum": 1},
					}
					success["headers"] = object{"Preference-Applied": object{"description": "Present when the list omits totals.", "schema": object{"type": "string", "enum": []string{"count=none"}}}}
				}
				op["responses"] = object{code: success, "default": object{"description": "Error"}}
			}
			if a, ok := m.CustomActions[r.Action]; ok {
				op["description"] = actionSummary(a)
				if p := a.Projection; p != nil {
					for _, list := range m.Routes {
						if list.Action == "list" && !list.Bulk {
							op["description"] = "Requires " + r.Permission + " and " + list.Permission + ". Returns authorized, active matches only."
						}
					}
					fields := object{}
					for alias, name := range p.Columns {
						fields[alias] = fieldSchema(m.Fields[name])
					}
					payload := object{"type": "object", "required": []string{"items", "truncated"}, "properties": object{
						"items":     object{"type": "array", "maxItems": p.Limit, "items": object{"type": "object", "additionalProperties": false, "properties": fields}},
						"truncated": object{"type": "boolean"},
					}}
					op["responses"].(object)[code] = object{"description": "Success", "content": object{"application/json": object{"schema": object{"type": "object", "properties": object{"data": payload}}}}}
				}
				if len(a.Output) > 0 {
					fields := object{}
					required := []string{}
					for _, k := range slices.Sorted(maps.Keys(a.Output)) {
						f := a.Output[k]
						fields[k] = fieldSchema(f)
						if f.Required {
							required = append(required, k)
						}
					}
					payload := object{"type": "object", "properties": fields, "additionalProperties": false}
					if len(required) > 0 {
						payload["required"] = required
					}
					if a.Async {
						code = "202"
						delete(op["responses"].(object), "200")
					}
					op["responses"].(object)[code] = object{"description": "Success", "content": object{"application/json": object{"schema": object{"type": "object", "properties": object{"data": payload}}}}}
				}
			}
			if r.Method != "GET" {
				op["responses"].(object)["422"] = object{"$ref": "#/components/responses/BusinessRuleError"}
			}
			if a, ok := m.CustomActions[r.Action]; ok && a.Target == "query" {
				var params []object
				for _, name := range slices.Sorted(maps.Keys(a.Input)) {
					f := a.Input[name]
					params = append(params, object{"name": name, "in": "query", "required": f.Required, "schema": fieldSchema(withExample(name, f))})
				}
				if len(params) > 0 {
					op["parameters"] = params
				}
			}
			if strings.Contains(r.Path, "{") {
				op["parameters"] = []object{{"name": m.ID, "in": "path", "required": true, "schema": object{"type": "string"}}}
			}
			if r.Action == "lookup" || r.Action == "list" || m.ExportAction(r.Action) {
				var params []object
				keys := []string{"ids", "q"}
				if r.Action == "list" || m.ExportAction(r.Action) {
					params = append(params, object{"name": "Prefer", "in": "header", "description": "Send count=none to omit total and pages. Use hasNext to continue.", "schema": object{"type": "string", "example": "count=none"}})
					if m.ExportAction(r.Action) {
						params = nil
					}
					keys = []string{"q", "page", "limit", "sort", "isArchived", "includeArchived"}
					if len(m.Statuses) > 0 {
						keys = append(keys, "status")
					}
					for _, k := range slices.Sorted(maps.Keys(m.Fields)) {
						f := m.Fields[k]
						if f.ListFilter() && !slices.Contains(keys, k) {
							keys = append(keys, k)
						}
					}
				}
				for _, k := range keys {
					field := object{"type": "string"}
					if k == "status" {
						field["enum"] = m.Statuses
					}
					if k == "page" || k == "limit" {
						field["type"] = "integer"
					}
					if k == "includeArchived" || k == "isArchived" {
						field["type"] = "boolean"
					}
					params = append(params, object{"name": k, "in": "query", "schema": field})
				}
				op["parameters"] = params
			}
			params, _ := op["parameters"].([]object)
			if m.Files && r.Action == "uploadFile" {
				params = append(params, object{
					"in": "header", "name": "X-Kimepop-Parent-Version", "required": false,
					"description": "Send the reviewed record version once, as decimal digits without leading zeros. A stale version returns 409 without attaching the file.",
					"schema":      object{"type": "integer", "minimum": 1, "maximum": 9007199254740991},
				})
				op["responses"].(object)["400"] = object{"description": "Invalid upload or parent version"}
				op["responses"].(object)["409"] = object{"description": "The record changed before the upload"}
				md.WriteString("| | Optional header X-Kimepop-Parent-Version | Reviewed parent version | Invalid values return 400. Stale uploads return 409. |\n")
			}
			if p := m.Release; p != nil && p.Document != nil && (r.Action == "uploadFile" || r.Action == "downloadFile" || slices.Contains(m.CustomActions[r.Action].To, p.Approval) || slices.Contains(m.CustomActions[r.Action].To, p.Granted)) {
				op["x-document-policy"] = p.Document
				op["responses"].(object)["403"] = object{"description": "Access or required document evidence could not be confirmed"}
			}
			if seconds := m.ReplayWindow(r.Action); seconds > 0 && !m.IAM && !r.Bulk {
				params = append(params, object{"in": "header", "name": "Idempotency-Key", "description": "Reuse for an identical retry by the same principal. The response must still be current and readable.", "schema": object{"type": "string", "minLength": 1, "maxLength": 200}})
				op["x-replay-seconds"] = seconds
				op["responses"].(object)["409"] = object{"description": "Request key or record conflict"}
				header := "Optional header `Idempotency-Key`"
				if r.Action != "create" {
					header = "Optional headers `Idempotency-Key` and `If-Match`"
					params = append(params, object{"in": "header", "name": "If-Match", "description": "Strong ETag from the current record.", "schema": object{"type": "string"}})
					op["responses"].(object)["412"] = object{"description": "Record precondition failed"}
				}
				fmt.Fprintf(&md, "| | %s | Replay for %d seconds | Identical request and current result required |\n", header, seconds)
			}
			if check := m.RequiredDelegation(r.Action); check != nil {
				params = append(params, object{"name": "X-Kimepop-Delegation", "in": "header", "required": true, "description": "Current delegation ID for the signed issuer, record and purpose.", "schema": object{"type": "string", "pattern": "^[A-Za-z0-9_-]{16,128}$"}})
				op["x-delegation"] = check
				op["responses"].(object)["403"] = object{"description": "Permission, independent review or current delegation could not be confirmed"}
				fmt.Fprintf(&md, "| | Required header `X-Kimepop-Delegation` | purpose:%s | %s / %s |\n", check.Purpose, check.Provider, check.Module)
			}
			if m.PrivacySubject != "" && !r.Bulk && slices.Contains([]string{"find", "update", "delete"}, r.Action) {
				params = append(params, object{"in": "header", "name": "X-Privacy-Request", "schema": object{"type": "string"}})
			}

			if m.ExportAction(r.Action) {
				params = append(params, object{"in": "header", "name": "X-Export-After", "schema": object{"type": "string"}})
			}
			if m.ReplicaReads && slices.Contains([]string{"find", "lookup", "list"}, r.Action) {
				params = append(params, object{"in": "header", "name": "X-Read-Consistency", "schema": object{"type": "string", "enum": []string{"strong", "eventual"}}})
			}
			if len(m.Relations) > 0 && (r.Action == "list" || r.Action == "find") {
				op["x-kimepop-relations"] = m.Relations
				params = append(params, object{"in": "query", "name": "expand", "schema": object{"type": "string"}}, object{"in": "query", "name": "asOf", "schema": object{"type": "string", "format": "date"}})
			}
			if action, custom := m.CustomActions[r.Action]; custom && action.Target == "record" {
				commandResponses(op["responses"].(object))
			}
			if len(params) > 0 {
				op["parameters"] = params
			}
			if r.Method != "GET" {
				op["x-event"] = r.Event
				op["requestBody"] = object{"required": r.Bulk || r.Action != "restore" && !(m.Unarchive && r.Action == "unarchive"), "content": object{"application/json": object{"schema": bodySchema(m, r)}}}
			}
			if m.FileAction(r.Action) || m.ExportAction(r.Action) {
				transferDocs(op, r, code)
			}
			if m.ValidateCreate && r.Action == "validateCreate" {
				create := r
				create.Action = "create"
				delete(op, "x-event")
				op["requestBody"] = object{"required": true, "content": object{"application/json": object{"schema": bodySchema(m, create)}}}
				op["responses"].(object)["200"] = object{"description": "Valid create request. No writes committed.", "content": object{"application/json": object{"schema": object{"type": "object", "properties": object{"data": object{"type": "object", "properties": object{"valid": object{"type": "boolean"}}}}}}}}
			}
			paths[r.Path][strings.ToLower(r.Method)] = op
		}
	}
	if p.iam && !p.Enterprise {
		schemas["AuthenticatedUser"] = schemas["user"]
		authDocs(paths, &md)
	}
	return pretty(object{"openapi": "3.0.3", "tags": tags, "info": object{"title": p.Name, "version": "1.0.0"}, "paths": paths,
		"components": object{"schemas": schemas, "responses": object{"BusinessRuleError": object{"description": "Business rule rejected the operation.", "content": object{"application/json": object{"schema": object{"type": "object", "properties": object{"success": object{"type": "boolean"}, "message": object{"type": "string"}, "error": object{"type": "object", "properties": object{"code": object{"type": "string", "enum": []string{"BUSINESS_RULE_ERROR"}}, "details": object{"type": "array", "items": object{"type": "string"}}}}}}}}}}, "securitySchemes": object{"bearerAuth": object{"type": "http", "scheme": "bearer", "bearerFormat": "JWT"}}}, "security": []object{{"bearerAuth": []string{}}}}), []byte(md.String())
}

func (p project) schemas() object {
	actor := object{"userId": object{"type": "string", "example": "u-10231"}, "email": object{"type": "string", "format": "email"}, "fullName": object{"type": "string", "example": "Grace Mushi"}}
	for _, field := range p.ActorFields {
		actor[field] = object{"type": "string"}
	}
	for k, f := range p.Actor {
		actor[k] = fieldSchema(f)
	}
	out := object{"ActorSnapshot": object{"type": "object", "properties": actor}}
	for _, m := range p.modules {
		props := object{m.ID: object{"type": "string"}, "version": object{"type": "integer"}, "isArchived": object{"type": "boolean"}, "archiveReason": object{"type": "string"}, "metadata": object{"type": "object"}}
		for _, name := range []string{"createdBy", "archivedBy", "lastModifiedBy"} {
			props[name] = object{"$ref": "#/components/schemas/ActorSnapshot"}
		}
		for _, name := range []string{"createdAt", "archivedAt", "lastModifiedAt"} {
			props[name] = object{"type": "string", "format": "date-time"}
		}
		if len(m.Statuses) > 0 {
			props["status"] = object{"type": "string", "enum": m.Statuses}
		}
		numberStates := object{}
		for _, name := range m.Numbers {
			n := m.Fields[name].Numbering
			if n == nil || (!n.Gapless && n.ReserveUntil == "" && n.VoidOn == "") {
				continue
			}
			states := []string{"issued"}
			if n.ReserveUntil != "" {
				states = append(states, "reserved")
			}
			if n.VoidOn != "" {
				states = append(states, "void")
			}
			numberStates[name] = object{"type": "string", "enum": states, "readOnly": true}
		}
		if len(numberStates) > 0 {
			props["metadata"].(object)["properties"] = object{
				"numberStates": object{"type": "object", "readOnly": true, "properties": numberStates},
			}
		}
		for k, f := range m.Fields {
			if f.InputOnly || f.Protected() || m.IAM && (k == "passwordHash" || k == "refreshTokenHash") {
				continue
			}
			props[k] = fieldSchema(withExample(k, f))
		}
		out[m.Entity] = object{"type": "object", "properties": props, "description": m.Description}
	}
	return out
}

func (p project) relationships(md *strings.Builder, m schema.Module) {
	if len(m.Transitions) > 0 {
		md.WriteString("\n| From | Allowed transitions |\n|---|---|\n")
		for _, s := range m.Statuses {
			fmt.Fprintf(md, "| %s | %s |\n", s, strings.Join(m.Transitions[s], ", "))
		}
	}
	if len(m.Relations) > 0 {
		md.WriteString("\n### Related records\n\nUse a declared expansion on a list or individual record. Each result requires list and find access to its target.\n\n")
		for _, name := range slices.Sorted(maps.Keys(m.Relations)) {
			rel := m.Relations[name]
			owner := rel.Module
			if rel.Forward {
				owner = m.Key
			}
			fmt.Fprintf(md, "- `?expand=%s` reads `%s` through `%s.%s` and returns its ID and %s.\n", name, rel.Module, owner, rel.Via, strings.Join(rel.Fields, ", "))
		}
	}
	outgoing, incoming := false, false
	for _, k := range slices.Sorted(maps.Keys(m.Fields)) {
		f := m.Fields[k]
		if f.Type != "ref" {
			continue
		}
		if !outgoing {
			md.WriteString("\n### References\n\n| Field and target | Conditions |\n|---|---|\n")
			outgoing = true
		}
		fmt.Fprintf(md, "| `%s` references `%s` |", k, f.To)
		if f.Checked() {
			md.WriteString(" Active target required")
		}
		if len(f.Status) > 0 {
			fmt.Fprintf(md, " with status %s", strings.Join(f.Status, ", "))
		}
		if !f.Checked() {
			md.WriteString(" Unchecked, nothing is checked")
		}
		if f.Within != "" {
			fmt.Fprintf(md, " within `%s`", f.Within)
		}
		if len(f.Copy) > 0 {
			mode := f.Mode
			if mode == "" {
				mode = "snapshot"
			}
			fmt.Fprintf(md, " (%s)", mode)
			for _, local := range slices.Sorted(maps.Keys(f.Copy)) {
				fmt.Fprintf(md, ", `%s` copies `%s`", local, f.Copy[local])
			}
		}
		md.WriteString(". |\n")
	}
	for _, key := range slices.Sorted(maps.Keys(p.modules)) {
		other := p.modules[key]
		for _, k := range slices.Sorted(maps.Keys(other.Fields)) {
			f := other.Fields[k]
			if f.To == m.Key {
				if !incoming {
					md.WriteString("\n### Referenced by\n\n| Source | Restrictions |\n|---|---|\n")
					incoming = true
				}
				fmt.Fprintf(md, "| Referenced by `%s.%s` | Restrict archive %t, restrict delete %t.", key, k, f.OnArchive == "restrict", f.OnDelete != "allow")
				if f.OnDelete == "allow" {
					md.WriteString(" References can dangle after deletion.")
				}
				md.WriteString(" |\n")
			}
		}
	}
}

func authDocs(paths map[string]object, md *strings.Builder) {
	md.WriteString("\n## Authentication\n\n| Method | Route | Access |\n|---|---|---|\n")
	for _, op := range []struct {
		name   string
		fields []string
	}{
		{"login", []string{"email", "password"}}, {"refresh", []string{"refreshToken"}}, {"me", nil}, {"logout", []string{"refreshToken"}}, {"change-password", []string{"currentPassword", "newPassword"}},
	} {
		path := "/api/v1/auth/" + op.name
		method, access := "POST", "Bearer token"
		desc := object{"operationId": camel(words("auth-" + op.name)), "security": []object{{"bearerAuth": []string{}}}, "tags": []string{"Identity and Access - Authentication"}, "summary": op.name, "responses": object{"200": object{"description": "Success"}, "401": object{"description": "Authentication required"}}}
		if op.name == "login" || op.name == "refresh" {
			desc["security"] = []object{}
			access = "Public"
		}
		response := object{"user": object{"$ref": "#/components/schemas/AuthenticatedUser"}}
		switch op.name {
		case "login", "refresh":
			response["accessToken"] = object{"type": "string"}
			response["refreshToken"] = object{"type": "string"}
			if op.name == "login" {
				desc["responses"].(object)["429"] = object{"description": "TooManyRequests"}
			}
		case "logout":
			response = object{"revoked": object{"type": "boolean"}}
		case "me":
			response = object{"user": object{"$ref": "#/components/schemas/ActorSnapshot"}, "permissions": object{"type": "array", "items": object{"type": "string"}}}
		case "change-password":
			desc["description"] = "The access token cannot be revoked and remains valid for up to 15 minutes. Check sessionsRevoked for cleanup failures."
			response = object{"changed": object{"type": "boolean"}, "sessionsRevoked": object{"type": "boolean"}}
		}
		desc["responses"].(object)["200"] = object{"description": "Success", "content": object{"application/json": object{"schema": object{"type": "object", "properties": object{"success": object{"type": "boolean"}, "message": object{"type": "string"}, "data": object{"type": "object", "properties": response}}}}}}
		if op.name == "me" {
			method = "GET"
		} else {
			props := object{}
			for _, k := range op.fields {
				f := object{"type": "string"}
				if k == "email" {
					f["format"] = "email"
				} else {
					f["format"] = "password"
					f["writeOnly"] = true
				}
				props[k] = f
			}
			body := object{"type": "object", "properties": props}
			if op.name != "logout" {
				body["required"] = op.fields
			}
			desc["requestBody"] = object{"required": op.name != "logout", "content": object{"application/json": object{"schema": body}}}
		}
		paths[path] = object{strings.ToLower(method): desc}
		fmt.Fprintf(md, "| %s | `%s` | %s |\n", method, path, access)
	}
}

func actionSummary(a schema.Action) string {
	parts := []string{a.Target}
	if len(a.From) > 0 {
		parts = append(parts, "from "+strings.Join(a.From, ", "))
	}
	if len(a.To) > 0 {
		parts = append(parts, "to "+strings.Join(a.To, ", "))
	}
	if len(a.Input) > 0 {
		parts = append(parts, "with input "+strings.Join(slices.Sorted(maps.Keys(a.Input)), ", "))
	}
	return strings.Join(parts, " ")
}

func writeUsage(md *strings.Builder, m schema.Module) {
	locked := []string{}
	filters := []string{"isArchived", "includeArchived"}
	if len(m.Statuses) > 0 {
		filters = append(filters, "status")
	}
	sortKeys := []string{"createdAt", "lastModifiedAt"}
	for _, k := range slices.Sorted(maps.Keys(m.Fields)) {
		f := m.Fields[k]
		if f.Parent {
			fmt.Fprintf(md, "\nParent field `%s`.\n", k)
		}
		if !f.Public() {
			continue
		}
		if f.Locked() {
			locked = append(locked, k)
		}
		sortKeys = append(sortKeys, k)
		if f.ListFilter() {
			filters = append(filters, k)
		}
	}
	if len(locked) > 0 {
		fmt.Fprintf(md, "\nLocked fields include %s.\n", strings.Join(locked, ", "))
	}
	if len(m.ManagedStatuses) > 0 {
		fmt.Fprintf(md, "\nManaged statuses include %s.\n", strings.Join(m.ManagedStatuses, ", "))
	}
	if slices.Contains(m.Actions, "list") {
		md.WriteString("\nSend `Prefer: count=none` to skip totals. Use `meta.hasNext` to continue.\n")
		fmt.Fprintf(md, "\nList filters include %s. Sort keys include %s.\n", strings.Join(filters, ", "), strings.Join(sortKeys, ", "))
	}
	if slices.Contains(m.Actions, "delete") {
		md.WriteString("\nPermanent delete requires a reason.\n")
	}
	if len(m.CustomActions) > 0 {
		md.WriteString("\n### Actions\n")
		for _, k := range slices.Sorted(maps.Keys(m.CustomActions)) {
			fmt.Fprintf(md, "\n- `%s` (%s)\n", k, actionSummary(m.CustomActions[k]))
		}
	}
}

func transferDocs(op object, r schema.Route, code string) {
	success := op["responses"].(object)[code].(object)
	op["x-event"] = r.Event
	op["description"] = "Requires the record read permission and operation-specific record policy."
	if strings.Contains(r.Path, "{attachmentKey}") {
		op["parameters"] = append(op["parameters"].([]object), object{"name": "attachmentKey", "in": "path", "required": true, "schema": object{"type": "string"}})
	}
	if r.Action == "downloadFile" || r.Action == "export" {
		media := "application/octet-stream"
		if r.Action == "export" {
			media = "text/csv"
			success["headers"] = object{"X-Has-Next": object{"description": "Request the next page when true.", "schema": object{"type": "boolean"}}}
		}
		success["content"] = object{media: object{"schema": object{"type": "string", "format": "binary"}}}
		return
	}
	data := object{"type": "object", "properties": object{
		"fileId": object{"type": "string"}, "contentType": object{"type": "string"}, "name": object{"type": "string"},
		"size": object{"type": "integer"}, "sha256": object{"type": "string"}, "createdAt": object{"type": "string", "format": "date-time"},
	}}
	switch r.Action {
	case "uploadFile":
		form := object{"type": "object", "required": []string{"file"}, "properties": object{"file": object{"type": "string", "format": "binary", "description": "One PDF, JPEG, PNG, TXT or CSV up to 8 MiB."}}}
		op["requestBody"] = object{"required": true, "content": object{"multipart/form-data": object{"schema": form}}}
		op["responses"].(object)["413"] = object{"description": "File too large"}
	case "listFiles":
		data = object{"type": "array", "items": data}
	case "deleteFile":
		data = object{"type": "object", "properties": object{"deleted": object{"type": "boolean"}}}
	}
	success["content"] = object{"application/json": object{"schema": object{"type": "object", "properties": object{"data": data, "success": object{"type": "boolean"}, "message": object{"type": "string"}}}}}
}

func structuredSchema(f schema.Field) object {
	props := object{}
	required := []string{}
	str := object{"type": "string"}
	switch f.Type {
	case "document":
		props["fileId"] = str
		props["sha256"] = object{"type": "string", "pattern": "^[a-f0-9]{64}$"}
		required = []string{"fileId", "sha256"}
	case "polymorphicRef":
		props["module"] = object{"type": "string", "enum": f.Targets}
		props["id"] = str
		required = []string{"module", "id"}
	case "geometry":
		return object{"type": "object", "required": []string{"type", "coordinates"}, "properties": object{"type": object{"type": "string", "enum": []string{"Point", "LineString", "Polygon"}}, "coordinates": object{"type": "array"}}}
	case "localizedText":
		return object{"type": "object", "additionalProperties": str, "minProperties": 1}
	case "dateRange":
		props["start"] = object{"type": "string", "format": "date"}
		props["end"] = props["start"]
		required = []string{"start", "end"}
	case "coordinates":
		props["latitude"] = object{"type": "number", "minimum": -90, "maximum": 90}
		props["longitude"] = object{"type": "number", "minimum": -180, "maximum": 180}
		required = []string{"latitude", "longitude"}
	case "address":
		for _, k := range []string{"country", "city", "region", "line1", "line2", "postalCode"} {
			props[k] = str
		}
		required = []string{"country", "city", "line1"}
	case "object":
		for _, k := range slices.Sorted(maps.Keys(f.Properties)) {
			child := f.Properties[k]
			props[k] = fieldSchema(child)
			if child.Required {
				required = append(required, k)
			}
		}
	case "quantity", "money":
		amount, unit, values := "value", "unit", f.Units
		if f.Type == "money" {
			amount, unit, values = "amount", "currency", f.Currencies
		}
		props[amount] = object{"type": "string", "format": "decimal", "pattern": f.DecimalPattern()}
		if len(values) > 0 {
			str["enum"] = values
		}
		props[unit] = str
		required = []string{amount, unit}
	}
	doc := object{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		doc["required"] = required
	}
	return doc
}

// Record commands use the same public record envelope as ordinary writes.
// Keep specialized descriptions (delegation, replay) when adding wire types.
func commandResponses(responses object) {
	envelope := object{"type": "object", "required": []string{"success", "message", "error"}, "properties": object{
		"success": object{"type": "boolean", "enum": []bool{false}},
		"message": object{"type": "string"},
		"error":   object{"type": "object", "properties": object{"code": object{"type": "string"}, "details": object{"type": "array", "items": object{"type": "string"}}}},
	}}
	for status, description := range map[string]string{
		"400": "Invalid request", "401": "Authentication required", "403": "Access denied", "404": "Record not found", "409": "Write conflict", "500": "The operation could not be completed",
	} {
		if responses[status] == nil {
			responses[status] = object{"description": description}
		}
	}
	for status, value := range responses {
		if status == "200" || status == "422" {
			continue
		}
		if response, ok := value.(object); ok && response["content"] == nil && response["$ref"] == nil {
			response["content"] = object{"application/json": object{"schema": envelope}}
		}
	}
}
