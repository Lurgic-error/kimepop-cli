package scaffold

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
)

// Resolve the same operation in the policy, client and portal. A prefix is
// only usable when ownership is unambiguous.
func workflowFor(s serviceSpec, row registerRow, id string) (string, error) {
	if v := row["Workflow"]; v != "" {
		return v, nil
	}
	var found string
	for _, candidate := range s.Owns {
		if strings.HasPrefix(id, candidate+"_") {
			if found != "" {
				return "", fmt.Errorf("ambiguous workflow on %s, supply Workflow on Routes", id)
			}
			found = candidate
		}
	}
	return found, nil
}

func (p *clientPackage) screen(id string, s serviceSpec, d serviceDesign) object {
	if p.screens[id] == nil {
		label := d.Workflows[id]["Title"]
		if label == "" {
			label = id
		}
		p.screens[id] = object{"id": id, "label": label, "owner": s.Name}
	}
	return p.screens[id]
}

// Only generate actions that are also available through the protected Go
// binding. Neither policy role names nor examples belong in a browser form.
func (p *clientPackage) form(s serviceSpec, d serviceDesign, op core.Operation, params map[string]object, body object) error {
	if !s.RegisterWorkflow || op.Anonymous || op.Private || !op.Idempotent || body["type"] != "object" {
		return nil
	}
	switch op.Permission {
	case "create", "revise", "submit", "assess", "return", "record":
	default:
		return nil
	}
	switch op.Method {
	case "POST", "PUT", "PATCH", "DELETE":
	default:
		return nil
	}
	id, err := workflowFor(s, d.Routes[op.ID], op.ID)
	if err != nil || id == "" {
		return err
	}
	var policy flowPolicy
	if err := json.Unmarshal(d.Policies[id], &policy); err != nil {
		return err
	}
	screen := p.screen(id, s, d)
	if screen["commands"] == nil {
		screen["commands"] = object{}
		screen["separate"] = policy.Separate
		hints := map[string]string{}
		for _, f := range d.Fields {
			if f["Workflow"] != id {
				continue
			}
			key := f["BodyPath"]
			if key == "" {
				continue
			}
			hints[key] = f["Widget"]
		}
		screen["widgets"] = hints
	}
	// Map unqualified column paths independently of the order of operations.
	if op.Permission == "create" || op.Permission == "revise" {
		if asMap(body["properties"])["fields"] != nil {
			hints := screen["widgets"].(map[string]string)
			for _, f := range d.Fields {
				if f["Workflow"] != id {
					continue
				}
				k, v := f["BodyPath"], f["Widget"]
				if k == "" {
					continue
				}
				if !strings.Contains(k, ".") {
					delete(hints, k)
					hints["fields."+k] = v
				}
			}
		}
	}
	commands := asMap(screen["commands"])
	if commands[op.Permission] != nil {
		return fmt.Errorf("duplicate %s form for %s", op.Permission, id)
	}
	shape, _ := clientShape(body)
	cmd := object{"operation": op.ID, "body": shape, "param": "", "key": params["header/idempotency-key"]["name"], "match": ""}
	for key, p := range params {
		if strings.HasPrefix(key, "path/") {
			cmd["param"] = p["name"]
		}
		if key == "header/if-match" {
			cmd["match"] = p["name"]
		}
		if strings.HasPrefix(key, "query/") && p["required"] == true {
			return nil
		}
	}
	if op.Permission == "create" && cmd["param"] != "" {
		return nil
	}
	commands[op.Permission] = cmd
	p.Operations[op.ID]["command"] = true
	return nil
}
