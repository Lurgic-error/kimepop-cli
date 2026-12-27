package core

import (
	"embed"
	"errors"
	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
)

//go:embed portal/index.html portal/app.js portal/app.css
var portalAssets embed.FS

func portalAsset(name string) []byte {
	switch name {
	case "choices.css":
		return []byte(portalChoiceStyle)
	case "choices.mjs":
		return []byte(portalChoiceScript)
	}
	data, err := portalAssets.ReadFile("portal/" + name)
	if err != nil {
		panic(err)
	}
	return data
}

// No project metadata or credentials enter the public shell. The same principal,
// grants, scoped reads and transaction checks as API clients apply to the portal.
func mountPortal(mux *http.ServeMux, repo Repository, modules []Module, auth Auth, prefix string) {
	var registers []Module
	for _, m := range modules {
		if m.Portal == nil {
			continue
		}
		if err := m.ValidatePortal(); err != nil {
			panic(err)
		}
		registers = append(registers, m)
	}
	if len(registers) == 0 {
		return
	}
	if strings.HasPrefix(prefix+"/", "/portal/") {
		panic("API_PREFIX conflicts with portal")
	}
	for name, contentType := range map[string]string{"index.html": "text/html", "app.js": "text/javascript", "app.css": "text/css", "choices.mjs": "text/javascript", "choices.css": "text/css"} {
		data := portalAsset(name)
		path := "/portal/" + name
		if name == "index.html" {
			path = "/portal"
		}
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", contentType+"; charset=utf-8")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			w.Header().Set("Content-Security-Policy", "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self'; connect-src 'self'")
			_, _ = w.Write(data)
		})
	}
	checkAttempt := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		actor, grants, err := principal(auth, r)
		if err != nil {
			fail(w, err)
			return
		}
		if r.URL.RawQuery != "" || r.ContentLength != 0 {
			fail(w, forbidden)
			return
		}
		var permitted bool
		for _, m := range registers {
			for _, route := range m.Routes {
				if portalWrite(m, route) && auth.Allows(actor, grants, route.Permission) {
					permitted = true
					break
				}
			}
		}
		if !permitted {
			fail(w, forbidden)
			return
		}
		key, err := attemptKey(auth, r, access{actor: actor, grants: grants})
		if err != nil {
			fail(w, err)
			return
		}
		// Exclusively close a missing attempt. A racing late business write must
		// then lose the same unique insert and roll back, including its outbox.
		status := ""
		err = repo.Transaction(r.Context(), func(tx Tx) error {
			row, err := tx.Get(portalReceipts, key)
			if errors.Is(err, ErrNotFound) {
				// A second browser may inspect an existing receipt. Only the
				// original reconciliation path can close a missing attempt.
				if r.Method == http.MethodGet {
					status = "unknown"
					return nil
				}
				status = "closed"
				return tx.Save(portalReceipts, key, 1, Record{"result": status, "at": time.Now().UTC().Format(time.RFC3339Nano)})
			}
			if err != nil {
				return err
			}
			status, _ = row["result"].(string)
			if status != "closed" && status != "committed" {
				return ErrConflict
			}
			return nil
		})
		if err != nil {
			fail(w, err)
			return
		}
		send(w, 200, Record{"data": status})
	}
	mux.HandleFunc("POST /portal/check", checkAttempt)
	mux.HandleFunc("GET /portal/receipt", checkAttempt)
	// This permission exposes only the published register configuration. It
	// cannot authorize identity administration or mutation of business records.
	mayInspect := func(m Module, actor Record, grants []string) bool {
		if !m.Portal.Administration || auth.Dev || !portalHuman(actor) || !slices.Contains(grants, m.Key+":portalAdmin") {
			return false
		}
		list, find := false, false
		for _, op := range m.Routes {
			if op.Bulk || !auth.Allows(actor, grants, op.Permission) {
				continue
			}
			list = list || op.Action == "list"
			find = find || op.Action == "find"
		}
		return list && find
	}
	mux.HandleFunc("GET /portal/administration/{module}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		actor, grants, err := principal(auth, r)
		if err != nil {
			fail(w, err)
			return
		}
		if _, _, err := linkScope(auth, r, access{actor: actor, grants: grants}); err != nil {
			fail(w, err)
			return
		}
		for _, m := range registers {
			if r.URL.RawQuery != "" || m.Key != r.PathValue("module") || !mayInspect(m, actor, grants) {
				continue
			}
			send(w, 200, Record{"data": Record{"version": m.Portal.Version, "title": m.Portal.Title, "columns": m.Portal.Columns, "dashboard": m.Portal.Dashboard, "timeline": m.Portal.Timeline, "commands": len(m.Portal.Commands)}})
			return
		}
		fail(w, forbidden)
	})
	mountDeadlineHistory(mux, repo, registers, auth)
	mux.HandleFunc("GET /portal/registers", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		actor, grants, err := principal(auth, r)
		if err != nil {
			fail(w, err)
			return
		}
		var result []Record
		for _, m := range registers {
			ops := map[string]bool{}
			for _, op := range m.Routes {
				if !op.Bulk && auth.Allows(actor, grants, op.Permission) {
					ops[op.Action] = true
				}
			}
			if !ops["list"] || !ops["find"] {
				continue
			}
			fields := []Record{}
			editable := false
			for _, k := range m.Portal.Columns {
				f := m.Fields[k]
				writable := f.Computed == nil && f.Numbering == nil && !f.Parent && (f.WritePermission == "" || auth.Allows(actor, grants, f.WritePermission))
				editable = editable || writable && !f.Locked()
				fields = append(fields, Record{"name": k, "type": f.Type, "values": f.Values, "required": f.Required, "create": writable, "edit": writable && !f.Locked(), "min": f.Min, "max": f.Max, "length": f.MaxLength})
			}
			for k, f := range m.Fields {
				if f.Required && f.Default == nil && f.DynamicDefault == "" && f.Computed == nil && f.Numbering == nil {
					found := false
					for _, col := range fields {
						if col["name"] == k && col["create"] == true {
							found = true
						}
					}
					if !found {
						ops["create"] = false
					}
				}
			}
			commands := []Record{}
			for _, name := range m.Portal.Commands {
				if check := m.RequiredDelegation(name); check != nil && (auth.Dev || !slices.Contains(grants, "purpose:"+check.Purpose)) {
					continue
				}
				if ops[name] {
					a := m.CustomActions[name]
					commands = append(commands, Record{"name": name, "delegated": m.RequiredDelegation(name) != nil, "path": a.Path, "from": a.From, "to": a.To[0]})
				}
			}
			var documents Record
			if p := m.Release; p != nil && ops["listFiles"] {
				f := m.Fields[p.Field]
				if f.Public() && (f.ReadPermission == "" || auth.Allows(actor, grants, f.ReadPermission)) {
					documents = Record{"document": p.Document, "field": p.Field, "upload": ops["uploadFile"], "link": ops["update"] && !f.Locked() && (f.WritePermission == "" || auth.Allows(actor, grants, f.WritePermission)), "download": ops["downloadFile"], "approval": p.Approval, "granted": p.Granted, "minutes": p.Minutes}
				}
			}
			result = append(result, Record{"receipts": ops["create"] || ops["update"] || len(commands) > 0, "application": m.Portal.Application, "dashboard": m.Portal.Dashboard, "administration": mayInspect(m, actor, grants), "module": m.Key, "deadlines": deadlinePath(m, auth, actor, grants), "eventPrefix": m.Prefix, "timeline": m.Portal.Timeline && ops["auditHistory"], "documents": documents, "workflow": len(m.Portal.Commands) > 0, "commands": commands, "title": m.Portal.Title, "path": routePath(prefix, m.Path), "id": m.ID, "fields": fields, "create": ops["create"], "edit": editable && ops["update"]})
		}
		if len(result) == 0 {
			fail(w, forbidden)
			return
		}
		tenant, org, err := linkScope(auth, r, access{actor: actor, grants: grants})
		if err != nil {
			fail(w, err)
			return
		}
		user, _ := actor["userId"].(string)
		send(w, 200, Record{"data": result, "development": auth.Dev, "scope": linkDigest("register", tenant, org, user)})
	})
}

const attemptHeader = "X-Kimepop-Attempt"
const portalReceipts = "_kp_portal_receipts"

var attemptPattern = regexp.MustCompile("^[a-f0-9]{32}$")

func attemptKey(auth Auth, r *http.Request, caller access) (string, error) {
	values := r.Header.Values(attemptHeader)
	id, _ := caller.actor["userId"].(string)
	if len(values) != 1 || !attemptPattern.MatchString(values[0]) || !portalHuman(caller.actor) {
		return "", forbidden
	}
	tenant, org, err := linkScope(auth, r, caller)
	if err != nil {
		return "", err
	}
	return linkDigest("portal-v1", tenant, org, id, values[0]), nil
}
func portalWrite(m Module, route schema.Route) bool {
	return m.Portal != nil && !route.Bulk && (route.Action == "create" || route.Action == "update" || slices.Contains(m.Portal.Commands, route.Action))
}
func bindPortalAttempt(r *http.Request, auth Auth, caller access, m Module, route schema.Route) (*http.Request, error) {
	if !portalWrite(m, route) {
		return nil, forbidden
	}
	key, err := attemptKey(auth, r, caller)
	if err != nil {
		return nil, err
	}
	return r.WithContext(application.WithDeliveryJournal(r.Context(), portalAttempt{key, m.Key})), nil
}

type portalAttempt struct{ key, module string }

func (a portalAttempt) Check(tx Tx) error {
	_, err := tx.Get(portalReceipts, a.key)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	return ErrConflict
}
func (a portalAttempt) Stage(tx Tx, events []Event) error {
	for _, event := range events {
		if event.Module == a.module && event.Operation != "" {
			return tx.Save(portalReceipts, a.key, 1, Record{"result": "committed", "at": event.OccurredAt})
		}
	}
	return ErrConflict
}
func (portalAttempt) Committed() {}
