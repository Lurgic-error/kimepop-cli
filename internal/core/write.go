package core

import (
	"encoding/json"
	"net/http"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func requestItems(r *http.Request, m Module, route schema.Route) ([]Record, error) {
	if m.ValidateCreate && route.Action == "validateCreate" {
		route.Action = "create"
	}
	var err error
	items := []Record{{}}
	if route.Bulk {
		var raw json.RawMessage
		if err = decode(r, &raw); err != nil {
			return nil, err
		}
		if raw[0] == '[' {
			err = json.Unmarshal(raw, &items)
		} else {
			var body struct {
				QueryBatch json.RawMessage
				Items      []Record
				IDs        []string
				Reason     string
			}
			err = json.Unmarshal(raw, &body)
			if body.QueryBatch != nil {
				var envelope map[string]json.RawMessage
				if json.Unmarshal(raw, &envelope) == nil {
					return queryBatch(m, route.Action, envelope)
				}
			}
			items = body.Items
			if route.Action != "create" && route.Action != "update" {
				items = nil
				for _, key := range body.IDs {
					items = append(items, Record{m.ID: key, "reason": body.Reason})
				}
			}
		}
		if err != nil || len(items) < 1 || len(items) > 100 {
			field := "items"
			if route.Action != "create" && route.Action != "update" {
				field = "ids"
			}
			message := field + " must be a non-empty array."
			if len(items) > 100 {
				message = "At most 100 " + field + " per bulk request."
			}
			return nil, application.Problem{Code: "VALIDATION_ERROR", Message: message, Field: field}
		}
	} else if r.ContentLength != 0 {
		if err = decode(r, &items[0]); err != nil {
			return nil, err
		}
	}
	// The URL owns a single-record identifier. Standard Node validators
	// project only declared request fields. Retain strict enterprise and IAM
	// validation, including denial of server-owned fields.
	for _, item := range items {
		if !route.Bulk && route.Action != "create" {
			delete(item, m.ID)
		}
		if m.Enterprise || m.IAM || route.Action != "create" && route.Action != "update" {
			continue
		}
		for key := range item {
			if route.Action == "update" && (key == "version" || key == "status" || route.Bulk && key == m.ID) {
				continue
			}
			f, ok := m.Fields[key]
			// Keep generated keys visible to the application so a submitted
			// number or formula result rejects the entire write, as in Node.
			if f.Numbering != nil || f.Computed != nil {
				continue
			}
			if !ok || f.Internal || f.InputOnly && route.Action == "update" {
				delete(item, key)
			}
		}
	}
	return items, nil
}
