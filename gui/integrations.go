package gui

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/Lurgic-error/kimepop-cli"
	"github.com/Lurgic-error/kimepop-cli/internal/integration"
)

// integrationFiles emits a per-service view. No unrelated service metadata,
// authority, connection strings or credentials belong in these files.
func integrationFiles(services, integrations []map[string]any, serviceName string) (map[string][]byte, error) {
	out := map[string][]byte{}
	if len(integrations) == 0 {
		return out, nil
	}
	type owner struct {
		Name    string
		Runtime string
		Owns    []string
	}
	var owners []owner
	data, err := json.Marshal(services)
	if err != nil || json.Unmarshal(data, &owners) != nil {
		return nil, errors.New("invalid service manifest")
	}
	runtimes := map[string]string{}
	modules := map[string]map[string]bool{}
	var runtime string
	for _, o := range owners {
		if modules[o.Name] != nil {
			return nil, errors.New("duplicate service owner")
		}
		runtimes[o.Name] = o.Runtime
		modules[o.Name] = map[string]bool{}
		for _, module := range o.Owns {
			modules[o.Name][module] = true
		}
		if o.Name == serviceName {
			runtime = o.Runtime
		}
	}
	if runtime != "go" && runtime != "node" {
		return nil, errors.New("missing integration service")
	}
	data, err = json.Marshal(map[string]any{"version": 1, "service": serviceName, "integrations": integrations})
	if err != nil {
		return nil, err
	}
	cfg, err := integration.ParseContracts(data)
	if err != nil {
		return nil, err
	}
	local := make([]integration.Link, 0, len(cfg.Integrations))
	for _, l := range cfg.Integrations {
		if (l.Ordered || strings.HasPrefix(l.Trigger, "action:")) && (runtimes[l.Source] != "go" || runtimes[l.Target] != "go") {
			return nil, errors.New("this contract requires Go at both ends")
		}
		if !modules[l.Source][l.SourceModule] || !modules[l.Target][l.TargetModule] {
			return nil, fmt.Errorf("check source and target module ownership for integration %s", l.ID)
		}
		if l.Source == serviceName || l.Target == serviceName {
			if runtime != "go" && strings.HasPrefix(l.Trigger, "action:") {
				return nil, errors.New("command triggers require two Go services")
			}
			local = append(local, l)
		}
	}
	if len(local) == 0 {
		return out, nil
	}
	cfg.Integrations = local
	open, async := integrationDocs(cfg)
	for name, doc := range map[string]any{"contracts": cfg, "openapi": open, "asyncapi": async} {
		text, err := json.MarshalIndent(doc, "", "  ")
		if err != nil {
			return nil, err
		}
		out["integrations/"+name+".json"] = append(text, '\n')
	}
	files := []string{"README.md", "client.go", "client_test.go"}
	check := "go test ./integrations"
	if runtime == "node" {
		files = []string{"README.md", "client.js", "client.d.ts", "client.test.cjs"}
		check = "node --test integrations/client.test.cjs"
	}
	var bindings, types, checks, senders strings.Builder
	mapReceipt := ""
	for _, l := range local {
		state := "Disabled"
		if l.Enabled {
			state = "Enabled"
		}
		credential := l.Env() + "_TOKEN"
		if l.ClientCredentials {
			credential = l.Env() + "_TOKEN_URL, " + l.Env() + "_CLIENT_ID, " + l.Env() + "_CLIENT_SECRET (optional " + l.Env() + "_TOKEN_CA_FILE)"
		}
		fmt.Fprintf(&bindings, "- %s · %s v%d · %s.%s → %s.%s · %s %s\n  %s with %s. Sender settings are %s_ORIGIN and %s.\n", state, l.ID, l.Version, l.Source, l.SourceModule, l.Target, l.TargetModule, l.Method, l.Path, l.Principal(), l.Permission, l.Env(), credential)
		name := strings.ReplaceAll(l.ID, "-", "_")
		if l.Source == serviceName {
			if runtime == "go" {
				params, args, result := "deliveryID string", "deliveryID", "DeliveryResult"
				if l.Ordered {
					params, args = "deliveryID, stream string, sequence int", "deliveryID, stream, sequence"
				}
				if l.ReceiptField != "" {
					result = "Receipt_" + name
				}
				signature := fmt.Sprintf("Send_%s(ctx context.Context, %s, payload Payload_%s) (%s, error)", name, params, name, result)
				fmt.Fprintf(&senders, "type Sender_%s interface {\n\t%s\n}\n\nfunc (ServiceClient) %s {\n\treturn Send_%s(ctx, %s, payload)\n}\n\nvar _ Sender_%s = ServiceClient{}\n\n", name, signature, signature, name, args, name)
			} else {
				fmt.Fprintf(&senders, "export interface Sender_%s {\n  send_%s: typeof client.send_%s;\n}\n\n", name, name, name)
			}
		}
		if runtime == "go" {
			// Contract tests bind both owners to the exact reviewed wire format.
			// A map gives stable JSON key order across generation hosts.
			rawLink, err := json.Marshal(l)
			if err != nil {
				return nil, err
			}
			var normalized map[string]any
			if err := json.Unmarshal(rawLink, &normalized); err != nil {
				return nil, err
			}
			reviewed, err := json.Marshal(normalized)
			if err != nil {
				return nil, err
			}
			fmt.Fprintf(&checks, "  case %q:\n   if link.Version != Version_%s || string(got) != `%s` { t.Fatal(\"contract differs from reviewed binding\", link.ID) }\n", l.ID, name, reviewed)
			fmt.Fprintf(&types, "const Version_%s = %d\n\n", name, l.Version)
			fmt.Fprintf(&types, "type Payload_%s struct {\n", name)
			for _, m := range l.Mappings {
				kind := map[string]string{"integer": "int64", "number": "float64", "boolean": "bool", "string": "string"}[m.Kind()]
				key := m.To
				if !m.Required {
					kind = "*" + kind
					key += ",omitempty"
				}
				fmt.Fprintf(&types, "\t%s%s %s `json:%q`\n", strings.ToUpper(m.To[:1]), m.To[1:], kind, key)
			}
			types.WriteString("}\n\n")
			if l.ReceiptField != "" {
				fmt.Fprintf(&types, "type Receipt_%s struct {\n\tID string `json:%q`\n\tStatus int `json:\"status\"`\n\tDuplicate bool `json:\"duplicate\"`\n}\n\n", name, l.ReceiptField)
				if l.Source == cfg.Service {
					fmt.Fprintf(&types, "func Send_%s(ctx context.Context, deliveryID string, payload Payload_%s) (Receipt_%s, error) {\n\tresult, err := send(ctx, %q, deliveryID, payload)\n\treturn Receipt_%s{ID: result.ReceiptID, Status: result.Status, Duplicate: result.Duplicate}, err\n}\n\n", name, name, name, l.ID, name)
				}
			} else if l.Source == cfg.Service && l.Ordered {
				fmt.Fprintf(&types, "func Send_%s(ctx context.Context, deliveryID, stream string, sequence int, payload Payload_%s) (integration.DeliveryResult, error) {\n\treturn integration.InvokeOrdered(ctx, raw, %q, deliveryID, stream, sequence, payload)\n}\n\n", name, name, l.ID)
			} else if l.Source == cfg.Service {
				fmt.Fprintf(&types, "func Send_%s(ctx context.Context, deliveryID string, payload Payload_%s) (integration.DeliveryResult, error) {\n\treturn send(ctx, %q, deliveryID, payload)\n}\n\n", name, name, l.ID)
			}
		} else {
			fmt.Fprintf(&types, "export interface Payload_%s {\n", name)
			for _, m := range l.Mappings {
				kind := m.Kind()
				if kind == "integer" {
					kind = "number"
				}
				optional := "?"
				if m.Required {
					optional = ""
				}
				fmt.Fprintf(&types, "  %s%s: %s;\n", m.To, optional, kind)
			}
			types.WriteString("}\n\n")
			result := "DeliveryResult"
			if l.ReceiptField != "" {
				result = "Receipt_" + name
				fmt.Fprintf(&types, "export interface %s {\n  %s: string;\n  status: number;\n  duplicate: boolean;\n}\n\n", result, l.ReceiptField)
				if l.Source == cfg.Service && mapReceipt == "" {
					snippet, err := kimepop.Assets.ReadFile("templates/integrations/receipt.js.tmpl")
					if err != nil {
						return nil, err
					}
					mapReceipt = strings.TrimSpace(string(snippet))
				}
			}
			if l.Source == cfg.Service {
				fmt.Fprintf(&types, "export function send_%s(deliveryId: string, payload: Payload_%s): Promise<%s>;\n\n", name, name, result)
			}
		}
	}
	if senders.Len() > 0 {
		if runtime == "go" {
			files = append(files, "senders.go")
		} else {
			files = append(files, "senders.d.ts")
		}
	}
	render := strings.NewReplacer("{{senders}}", strings.TrimSpace(senders.String()), "{{mapReceipt}}", mapReceipt, "{{count}}", fmt.Sprint(len(local)), "{{checks}}", checks.String(), "{{test}}", check, "{{bindings}}", strings.TrimSpace(bindings.String()), "{{types}}", strings.TrimSpace(types.String()), "{{service}}", serviceName, "{{module}}", "kimepop.local/"+serviceName)
	for _, name := range files {
		template, err := kimepop.Assets.ReadFile("templates/integrations/" + name + ".tmpl")
		if err != nil {
			return nil, err
		}
		out["integrations/"+name] = []byte(render.Replace(string(template)))
	}
	return out, nil
}

func integrationDocs(cfg integration.Contracts) (map[string]any, map[string]any) {
	type obj = map[string]any
	info := obj{"title": cfg.Service + " service integrations", "version": "1.0.0"}
	paths, channels := obj{}, obj{}
	open := obj{"openapi": "3.0.3", "info": info, "paths": paths, "security": []obj{{"bearer": []string{}}}, "components": obj{"securitySchemes": obj{"bearer": obj{"type": "http", "scheme": "bearer", "bearerFormat": "JWT"}}}}
	async := obj{"asyncapi": "2.6.0", "info": info, "channels": channels}
	var headers []obj
	for _, key := range []string{"Idempotency-Key", "X-Kimepop-Integration", "X-Kimepop-Source", "X-Kimepop-Version", "X-Kimepop-Tenant", "X-Kimepop-Organization", "traceparent"} {
		headers = append(headers, obj{"name": key, "in": "header", "required": key != "traceparent" && key != "X-Kimepop-Organization", "schema": obj{"type": "string"}})
	}
	operations := map[string]obj{}
	acknowledgement := func(duplicate bool) obj {
		yes := obj{"type": "boolean", "enum": []bool{true}}
		description := "Created"
		required := []string{"success"}
		properties := obj{"success": yes}
		if duplicate {
			description = "Already processed"
			required = append(required, "duplicate")
			properties["duplicate"] = yes
		}
		receipt := obj{"description": "The committed Idempotency-Key.", "required": true,
			"schema": obj{"type": "string", "pattern": "^[A-Za-z0-9_-]{16,128}$"}}
		schema := obj{"type": "object", "required": required, "properties": properties}
		return obj{"description": description, "headers": obj{"X-Kimepop-Receipt": receipt},
			"content": obj{"application/json": obj{"schema": schema}}}
	}
	for _, l := range cfg.Integrations {
		props := obj{}
		required := []string{}
		for _, m := range l.Mappings {
			props[m.To] = obj{"type": m.Kind()}
			if m.Required {
				required = append(required, m.To)
			}
		}
		payload := obj{"title": l.ID, "type": "object", "properties": props, "additionalProperties": false, "x-version": l.Version, "x-target": l.Target, "x-required-permission": l.Permission, "x-enabled": l.Enabled}
		if l.ReceiptField != "" {
			payload["x-receipt-field"] = l.ReceiptField
		}
		if l.ExternalWebhook {
			payload["x-external-webhook"] = true
		}
		if l.Synchronize {
			payload["x-synchronize"] = []string{"sourceStream", "sourceSequence"}
		}
		if l.Compensates != "" {
			payload["x-compensates"] = l.Compensates
		}
		if l.AfterDelivery != "" {
			payload["x-after-delivery"] = l.AfterDelivery
		}
		if l.Protocol == "queue" {
			payload["x-kimepop-queue"] = l.Topic
		}
		if l.ClientCredentials {
			payload["x-sender-authentication"] = "client_credentials"
		}
		if l.AuditReceipts {
			payload["x-audit-receipts"] = true
		}
		if l.DeliverAt != "" {
			payload["x-first-delivery-utc"] = l.DeliverAt
		}
		if l.Transition != nil {
			payload["x-trigger-transition"] = l.Transition
		}
		if l.Ordered {
			payload["x-record-order"] = []string{"X-Kimepop-Stream", "X-Kimepop-Sequence"}
		}
		if len(required) > 0 {
			payload["required"] = required
		}
		if operations[l.Path] == nil {
			schema := obj{"anyOf": []obj{}}
			operations[l.Path] = schema
			paths[l.Path] = obj{"post": obj{"parameters": headers, "requestBody": obj{"required": true, "content": obj{"application/json": obj{"schema": schema}}}, "responses": obj{
				"201": acknowledgement(false), "200": acknowledgement(true), "401": obj{"description": "Authentication required"}, "403": obj{"description": "Forbidden"}, "409": obj{"description": "Conflicting delivery ID"},
			}}}
		}
		schema := operations[l.Path]
		schema["anyOf"] = append(schema["anyOf"].([]obj), payload)
		if l.Protocol != "event" && l.Protocol != "queue" {
			continue
		}
		if channels[l.Topic] == nil {
			channels[l.Topic] = obj{}
		}
		channel := channels[l.Topic].(obj)
		direction := "publish"
		if cfg.Service == l.Target {
			direction = "subscribe"
		}
		if channel[direction] == nil {
			channel[direction] = obj{"message": obj{"oneOf": []obj{}}}
		}
		messages := channel[direction].(obj)["message"].(obj)
		messages["oneOf"] = append(messages["oneOf"].([]obj), obj{"name": l.ID, "contentType": "application/json", "payload": payload})
	}
	return open, async
}
