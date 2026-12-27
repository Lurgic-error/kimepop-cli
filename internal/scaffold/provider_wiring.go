package scaffold

import (
	"fmt"
	"maps"
	"slices"
	"strings"
)

var providerTypes = map[string]string{
	"payment": "Payment", "notification": "Notification", "publisher": "Publisher",
	"authentication": "Authentication", "authorization": "Authorization", "storage": "Storage",
}

// Never fetch a package or execute extension code during generation.
// A reviewed, project-local Go adapter must satisfy its port at build time.
func (e extensions) providers(module string) []byte {
	var result strings.Builder
	result.WriteString(banner + "package integrations\nimport (\n")
	fmt.Fprintf(&result, "%q\n", module+"/internal/application/ports")
	aliases := map[string]string{}
	names := slices.Sorted(maps.Keys(e.manifests))
	types := slices.Sorted(maps.Keys(providerTypes))
	for _, name := range names {
		for _, kind := range types {
			adapter := e.manifests[name].Providers[kind]
			if adapter == "" || aliases[adapter] != "" {
				continue
			}
			alias := fmt.Sprintf("adapter%d", len(aliases))
			fmt.Fprintf(&result, "%s %q\n", alias, module+"/internal/adapters/"+adapter)
			aliases[adapter] = alias
		}
	}
	result.WriteString(")\n")
	for _, kind := range types {
		port := providerTypes[kind]
		fmt.Fprintf(&result, "var %s = map[string]func() ports.%s{\n", port, port)
		for _, name := range names {
			if adapter := e.manifests[name].Providers[kind]; adapter != "" {
				fmt.Fprintf(&result, "%q: %s.New%s,\n", name, aliases[adapter], port)
			}
		}
		result.WriteString("}\n")
	}
	return []byte(result.String())
}
