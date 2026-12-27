package scaffold

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Use the same field representations as the domain model. Private and
// write-only fields cannot appear in declared responses.
func commandFields(b *strings.Builder, fields map[string]schema.Field) {
	for _, key := range slices.Sorted(maps.Keys(fields)) {
		f := fields[key]
		kind := goFieldType(f, "domain.Record")
		tag := key
		if !f.Required {
			tag += ",omitempty"
		}
		fmt.Fprintf(b, "%s %s `json:%q`\n", strings.ToUpper(key[:1])+key[1:], kind, tag)
	}
}

func commandTypes(m schema.Module) string {
	var b strings.Builder
	for _, key := range slices.Sorted(maps.Keys(m.CustomActions)) {
		a := m.CustomActions[key]
		if a.Builtin != "" {
			continue
		}
		name := strings.ToUpper(key[:1]) + key[1:]
		fmt.Fprintf(&b, "type %sRequest struct {\n", name)
		commandFields(&b, a.Input)
		fmt.Fprintf(&b, "}\ntype %sResponse struct {\n", name)
		switch {
		case a.Target == "record":
			b.WriteString("Data domain.Entity `json:\"data\"`\n")
		case len(a.Output) > 0:
			b.WriteString("Data struct{\n")
			commandFields(&b, a.Output)
			b.WriteString("} `json:\"data\"`\n")
		default:
			b.WriteString("Data any `json:\"data\"`\n")
		}
		b.WriteString("}\n")
	}
	return b.String()
}

// Keep the existing hook signature and normalized map (including omitted vs
// explicit null). The typed boundary runs in the caller's transaction.
func commandAdapter(b *strings.Builder, fn string, a schema.Action, unavailable bool) string {
	name := strings.TrimPrefix(fn, "action")
	adapter := "invoke" + name
	fmt.Fprintf(b, "func %s(ctx *core.ActionContext) error {\n", adapter)
	if unavailable {
		b.WriteString("return core.Reject(\"This command requires an implementation.\")\n}\n")
		return adapter
	}
	fmt.Fprintf(b, `
 var request usecase.%sRequest
 payload,err:=json.Marshal(ctx.Input)
 if err!=nil{return err}
 if err=json.Unmarshal(payload,&request);err!=nil{return core.Reject("Invalid command input.")}
 if err=%s(ctx);err!=nil{return err}
 `, name, fn)
	if len(a.Output) > 0 {
		fmt.Fprintf(b, `
 var response usecase.%sResponse
 payload,err=json.Marshal(ctx.Data)
 if err!=nil{return err}
 return json.Unmarshal(payload,&response.Data)
 `, name)
	} else {
		b.WriteString("return nil\n")
	}
	b.WriteString("}\n")
	return adapter
}
