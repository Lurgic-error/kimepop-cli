// Package kimepop embeds the API sources so the CLI can scaffold offline.
package kimepop

import "embed"

//go:embed docs/*.md templates/presets/iam/*.spec.js go.mod go.sum internal/addons/* internal/operations/*.go internal/telemetry/*.go internal/integration/*.go internal/analytics/*.go internal/dispatch/*.go internal/jobs/*.go internal/documents/*.go internal/blob/*.go internal/process/*.go internal/schema/*.go internal/core/*.go internal/core/portal/* internal/application/*.go internal/identity/*.go internal/store/*.go internal/scaffold/project/*
//go:embed templates/core/utils/fieldValues.js templates/core/utils/inflection.js
//go:embed docs/designs/go-embedded.kimepop.json docs/designs/go-standalone.kimepop.json
//go:embed templates/integrations/*.tmpl
//go:embed templates/core/utils/workflow-policy.mjs
var Assets embed.FS

// SwaggerStyle is the local theme shared by both generated API explorers.
//
//go:embed templates/project/src/docs/swagger.css
var SwaggerStyle string

//go:embed templates/project/src/docs/explorer.css
var ExplorerStyle string

//go:embed templates/project/src/docs/swagger-interactions.js
var SwaggerInteractions string

//go:embed templates/project/src/docs/explorer.js
var ExplorerScript string
