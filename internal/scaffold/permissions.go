package scaffold

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"maps"
	"slices"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type permissionOptions struct {
	actor, action, module, claims, record, grants string
	present                                       map[string]bool
	repeated                                      bool
}

func (o *permissionOptions) flags(f *flag.FlagSet) {
	o.claims, o.record = "{}", "{}"
	o.present = make(map[string]bool)
	add := func(name, help string, dst *string) {
		f.Func(name, help, func(value string) error {
			// Delay rejection until parsing ends. Returning a flag error
			// would echo the actor, record or claims in the diagnostic.
			if o.present[name] {
				o.repeated = true
				return nil
			}
			o.present[name] = true
			*dst = value
			return nil
		})
	}
	add("actor", "synthetic user ID and seed role", &o.actor)
	add("action", "declared action", &o.action)
	add("module", "module key", &o.module)
	add("claims", "synthetic actor attributes as JSON", &o.claims)
	add("record", "synthetic record as JSON", &o.record)
	add("grants", "explicit synthetic permissions in place of seed role", &o.grants)
}

// Projected queries require both the action grant and the list grant.
func routeGrants(def schema.Module, r schema.Route) []string {
	required := []string{r.Permission}
	if def.CustomActions[r.Action].Builtin == "records" {
		for _, list := range def.Routes {
			if list.Action == "list" && !list.Bulk && list.Permission != r.Permission {
				required = append(required, list.Permission)
				break
			}
		}
	}
	return required
}

func coversGrants(granted, required []string) bool {
	return !slices.ContainsFunc(required, func(g string) bool { return !identity.Allows(granted, g) })
}

func (p project) inspectPermissions(op string, o permissionOptions, w io.Writer) error {
	var roles []struct {
		Name        string
		Permissions []string
	}
	if p.iam {
		if err := p.checkSeed(p.registry()); err != nil {
			return err
		}
		if err := json.Unmarshal(p.seed, &roles); err != nil {
			return err
		}
	}
	if op == "matrix" {
		fmt.Fprintln(w, "role\tmodule\taction\tpermission\troute grant")
		for _, key := range slices.Sorted(maps.Keys(p.modules)) {
			for _, route := range p.modules[key].Routes {
				required := routeGrants(p.modules[key], route)
				permission := strings.Join(required, " + ")
				if len(roles) == 0 {
					fmt.Fprintf(w, "-\t%s\t%s\t%s\tunassigned\n", key, route.Action, permission)
				}
				for _, role := range roles {
					decision := "deny"
					if coversGrants(role.Permissions, required) {
						decision = "allow"
					}
					fmt.Fprintf(w, "%q\t%s\t%s\t%s\t%s\n", role.Name, key, route.Action, permission, decision)
				}
			}
		}
		return nil
	}
	def, ok := p.modules[o.module]
	if op != "explain" || !ok || o.actor == "" || o.action == "" {
		return fmt.Errorf("expected permissions matrix or explain with actor, module and action")
	}
	var claims, row app.Record
	for _, v := range []struct {
		data   string
		target *app.Record
	}{{o.claims, &claims}, {o.record, &row}} {
		raw := []byte(v.data)
		if len(raw) > 65536 || schema.CheckJSON(raw) != nil || json.Unmarshal(raw, v.target) != nil || *v.target == nil {
			return fmt.Errorf("use a synthetic JSON object")
		}
	}
	if _, present := claims["userId"]; present {
		return fmt.Errorf("set actor identity with --actor")
	}
	claims["userId"] = o.actor
	var grants []string
	for _, role := range roles {
		if role.Name == o.actor {
			grants = role.Permissions
		}
	}
	if o.present["grants"] {
		grants = strings.Split(o.grants, ",")
		if slices.ContainsFunc(grants, func(g string) bool { return strings.TrimSpace(g) == "" }) {
			return fmt.Errorf("supply comma-separated grants without empty entries or omit --grants")
		}
	}
	for _, route := range def.Routes {
		if route.Action != o.action {
			continue
		}
		required := routeGrants(def, route)
		d := app.Decision{Reason: "missing grant"}
		if coversGrants(grants, required) {
			d = app.ExplainDeclaredRecord(def, claims, grants, o.action, row, time.Now())
		}
		decision := "deny"
		if d.Allowed {
			decision = "allow"
			if d.Reason == "domain policy" {
				d.Reason = "route grant"
			}
		}
		_, err := fmt.Fprintf(w, "%s %s (%s)\nSynthetic declaration check only. Runtime hooks and stored assignments are excluded.\n", decision, strings.Join(required, " + "), d.Reason)
		return err
	}
	return fmt.Errorf("unknown action")
}
