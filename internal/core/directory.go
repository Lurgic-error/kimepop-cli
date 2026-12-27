package core

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

const (
	scimPath    = "/scim/v2/Users"
	scimUser    = "urn:ietf:params:scim:schemas:core:2.0:User"
	scimMessage = "urn:ietf:params:scim:api:messages:2.0:"
)

var directoryFilter = regexp.MustCompile(`(?i)^(userName|externalId) +eq +"([^"\\]{1,256})"$`)

func directoryQuery(r *http.Request, q *app.DirectoryCommand) bool {
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return false
	}
	q.Limit = 100
	for k, items := range values {
		if len(items) != 1 {
			return false
		}
		switch k {
		case "filter":
			m := directoryFilter.FindStringSubmatch(items[0])
			if m == nil {
				return false
			}
			if strings.EqualFold(m[1], "userName") {
				q.UserName = m[2]
			} else {
				q.ExternalID = m[2]
			}
		case "startIndex", "count":
			n, err := strconv.Atoi(items[0])
			if err != nil || n < 0 {
				return false
			}
			if k == "startIndex" {
				q.Offset = max(0, n-1)
			} else {
				q.Limit = min(n, 100)
			}
		default:
			return false
		}
	}
	return true
}

func directoryPayload(r *http.Request, q *app.DirectoryCommand) bool {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/scim+json" && media != "application/json" {
		return false
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 65537))
	if err != nil || len(raw) > 65536 || schema.CheckJSON(raw) != nil {
		return false
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if q.Operation == "activate" {
		var patch struct {
			Schemas    []string
			Operations []struct {
				Op, Path string
				Value    *bool
			}
		}
		if d.Decode(&patch) != nil || len(patch.Schemas) != 1 || patch.Schemas[0] != scimMessage+"PatchOp" || len(patch.Operations) != 1 {
			return false
		}
		change := patch.Operations[0]
		if !strings.EqualFold(change.Op, "replace") || !strings.EqualFold(change.Path, "active") || change.Value == nil {
			return false
		}
		q.Active = *change.Value
		return true
	}
	var input struct {
		Schemas              []string
		ExternalID, UserName string
		Active               *bool
	}
	if d.Decode(&input) != nil || len(input.Schemas) != 1 || input.Schemas[0] != scimUser || input.Active == nil {
		return false
	}
	q.ExternalID, q.UserName, q.Active = input.ExternalID, input.UserName, *input.Active
	return true
}

func (a api) mountDirectory(mux *http.ServeMux) {
	for route, op := range map[string]string{
		"GET " + scimPath: "list", "POST " + scimPath: "create", "GET " + scimPath + "/{id}": "read",
		"PATCH " + scimPath + "/{id}": "activate", "PUT " + scimPath + "/{id}": "replace", "DELETE " + scimPath + "/{id}": "remove",
	} {
		mux.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "application/scim+json")
			send := func(status int, row Record) {
				w.WriteHeader(status)
				if row != nil {
					_ = json.NewEncoder(w).Encode(row)
				}
			}
			deny := func(code int) {
				send(code, Record{"schemas": []string{scimMessage + "Error"}, "status": strconv.Itoa(code), "detail": http.StatusText(code)})
			}
			actor, grants, err := principal(a.auth, r)
			if err != nil {
				deny(401)
				return
			}
			if actor["principalType"] != "service" || actor["userId"] != a.auth.DirectoryClient {
				deny(403)
				return
			}
			q := app.DirectoryCommand{Operation: op, ID: r.PathValue("id"), Match: r.Header.Get("If-Match"), Actor: actor, Grants: grants}
			if len(r.Header.Values("If-Match")) > 1 || len(r.Header.Values("If-Match")) == 1 && (strings.TrimSpace(q.Match) == "" || op == "list" || op == "create") || op != "list" && r.URL.RawQuery != "" || op == "list" && !directoryQuery(r, &q) {
				deny(400)
				return
			}
			if (op == "create" || op == "activate" || op == "replace") && !directoryPayload(r, &q) {
				deny(400)
				return
			}
			rows, total, err := a.service.Directory(r.Context(), q)
			if err != nil {
				var problem app.Problem
				switch {
				case errors.Is(err, app.ErrConflict):
					deny(409)
				case errors.Is(err, app.ErrNotFound):
					deny(404)
				case errors.As(err, &problem):
					switch problem.Code {
					case "AUTHORIZATION_ERROR":
						deny(403)
					case "PRECONDITION_FAILED":
						deny(412)
					default:
						deny(400)
					}
				default:
					deny(503)
				}
				return
			}
			for _, row := range rows {
				row["schemas"] = []string{scimUser}
			}
			if op == "list" {
				send(200, Record{"schemas": []string{scimMessage + "ListResponse"}, "Resources": rows, "totalResults": total, "itemsPerPage": len(rows), "startIndex": q.Offset + 1})
				return
			}
			if op == "remove" {
				send(204, nil)
				return
			}
			row := rows[0]
			w.Header().Set("ETag", row["meta"].(Record)["version"].(string))
			if op == "create" {
				w.Header().Set("Location", scimPath+"/"+row["id"].(string))
				send(201, row)
			} else {
				send(200, row)
			}
		})
	}
}
