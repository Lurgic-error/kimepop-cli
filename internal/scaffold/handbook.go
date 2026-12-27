package scaffold

import (
	"fmt"
	"html"
	"maps"
	"slices"
	"strings"
)

func cell(value string) string {
	return strings.NewReplacer("|", "&#124;", "\r", " ", "\n", " ", "`", "&#96;").Replace(html.EscapeString(value))
}

// Keep the handbook self-contained for an offline checkout. Only generator
// identifiers enter diagram syntax. Descriptions are rendered as plain text.
func (p project) handbook() []byte {
	var b strings.Builder
	line := func(pattern string, args ...any) { fmt.Fprintf(&b, pattern+"\n", args...) }
	line("# %s service handbook", cell(p.Name))
	api, _ := p.docs()
	line("\nGenerator %s · API revision %s\n", version, contentHash(api))
	line("## Change log")
	line("Track changes in version control with the API revision. Run kimepop-go api-diff against the previous OpenAPI document and review permission and event changes.")
	line("\n## Architecture and dependencies\n\n```mermaid\nflowchart LR\n Client --> HTTP --> Application --> Repository --> Database\n Application --> Policy\n Repository --> Audit")
	if p.Enterprise {
		line(" Repository --> Outbox --> Dispatcher --> Subscriber\n Identity --> HTTP")
	}
	keys := slices.Sorted(maps.Keys(p.modules))
	for i, k := range keys {
		m := p.modules[k]
		line(" Application --> M%d[%s]", i, k)
		for j, f := range slices.Sorted(maps.Keys(m.Fields)) {
			if m.Fields[f].ExternalContract != "" {
				line(" M%d --> External%d_%d[External reference]", i, i, j)
			}
		}
	}
	line("```\n\n## Write sequence\n\n```mermaid\nsequenceDiagram\n Client->>API: Authenticated request\n API->>UseCase: Actor and grant scope\n UseCase->>Repository: Begin transaction\n UseCase->>UseCase: Check policy and validate\n UseCase->>Repository: Write record and audit\n Repository-->>UseCase: Commit or rollback\n UseCase-->>API: Result\n API-->>Client: Filtered response\n```")
	line("\n## Database schema\n\nDriver %s. kp_records holds module, id, version and record data in the shared record layout. kp_audit retains mutation history. Inspect the current physical schema with kimepop-go migrate inspect.", cell(p.Database))
	line("\n```mermaid\nerDiagram")
	for _, k := range keys {
		m := p.modules[k]
		line(" %s {\n  string %s PK", k, m.ID)
		for _, key := range slices.Sorted(maps.Keys(m.Fields)) {
			line("  %s %s", m.Fields[key].Type, key)
		}
		line(" }")
		for _, key := range slices.Sorted(maps.Keys(m.Fields)) {
			f := m.Fields[key]
			if _, ok := p.modules[f.To]; ok {
				line(" %s }o--o| %s : %s", k, f.To, key)
			}
		}
	}
	line("```")
	for _, k := range keys {
		m := p.modules[k]
		line("\n## %s\n\n%s\n\n%s", k, cell(m.Description), cell(m.BusinessContext))
		line("\n### Data dictionary\n\n|Field|Type|Required|Classification|Description|\n|---|---|---|---|---|")
		for _, key := range slices.Sorted(maps.Keys(m.Fields)) {
			f := m.Fields[key]
			kind := f.Type
			if f.Array {
				kind += "[]"
			}
			line("|%s|%s|%t|%s|%s|", key, kind, f.Required, cell(f.Classification), cell(f.Description))
			if f.ExternalContract != "" {
				line("|%s reference|%s| |external|Use the owning service contract|", key, cell(f.ExternalContract))
			}
		}
		line("\n### Permission matrix and event catalogue\n\n|Action|HTTP|Permission|Event|\n|---|---|---|---|")
		for _, r := range m.Routes {
			line("|%s|%s %s|%s|%s|", cell(r.Action), r.Method, cell(r.Path), cell(r.Permission), cell(r.Event))
		}
		line("\n### Business rules and workflow\n\nVersion required on writes %t. Published records locked %t. Review domain rules and hooks before rollout.", m.RequireVersion, m.LockPublished)
		if len(m.Statuses) > 0 {
			line("\n```mermaid\nstateDiagram-v2")
			ids := map[string]int{}
			for i, status := range m.Statuses {
				ids[status] = i
				line(" state \"%s\" as S%d", cell(strings.ReplaceAll(status, "\"", "")), i)
			}
			line(" [*] --> S%d", ids[m.InitialStatus])
			for _, status := range m.Statuses {
				for _, next := range m.Transitions[status] {
					line(" S%d --> S%d", ids[status], ids[next])
				}
			}
			line("```")
		}
	}
	b.Write(asset(projectAssets + "handbook.md.tmpl"))
	return []byte(b.String())
}
