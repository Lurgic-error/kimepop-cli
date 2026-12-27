# Reviewed client labels in Go and Node.js

Use one service-owned JSON file for English and Kiswahili. A web page, mobile client or document generator can consume a flat dictionary of rendered strings. Choose the keys in the service after checking permissions. Keep translations separate from field names, record values, workflow identifiers and the generated administration catalogue.

## Prepare the catalogue

Save this example as `client-labels.json` in the generated project root. Review the wording and placeholders in both languages. Store the file with the application source so the service owner can review changes during an upgrade.

```json
{
  "en": {
    "claim.title": "Claim for {{.name}}",
    "claim.send": "Submit"
  },
  "sw": {
    "claim.title": "Dai la {{.name}}",
    "claim.send": "Wasilisha"
  }
}
```

Use two matching sets of 1–1,000 keys. Each key has at least two dot-separated parts and at most 128 ASCII characters. Each part starts with a letter and continues with letters, digits or underscores. Existing names, including the built-in labels, cannot be replaced. Each message must contain visible text and fit in 4,096 UTF-8 bytes. Only simple placeholders such as `{{.name}}` can use braces. Both translations must use the same placeholders the same number of times. Word order may differ.

Load a reviewed file at startup. A failed validation leaves the original pack intact. The service can choose a separate pack for each language without changing other requests. Do not take templates, file paths or arbitrary key lists from a request.

## Node.js

Run the following from an application module at the project root. Upgrade an older generated core first, then regenerate and restart the application.

```js
const { locale } = require("./src/core");
const sw = locale("sw", "TZ", "Africa/Dar_es_Salaam")
  .withCatalogue(require("./client-labels.json"));
const labels = sw.labels(["claim.title", "field.name"], { name: "Ali" });
```

## Go

Install the bundled package with `kimepop-go extension install locale`. If you have an older copy, compare it with a fresh generated project and merge reviewed changes before building. The installer preserves locally edited add-ons. This example assumes a generated project named `review`.

```go
package main

import (
    "encoding/json"
    "os"
    "time"

    "kimepop.local/review/internal/addons/locale"
)

func claimLabels() (map[string]string, error) {
    raw, err := os.ReadFile("client-labels.json")
    if err != nil {
        return nil, err
    }
    var catalogue map[string]map[string]string
    if err := json.Unmarshal(raw, &catalogue); err != nil {
        return nil, err
    }
    base, err := locale.Load("sw", "TZ", "Africa/Dar_es_Salaam", time.July)
    if err != nil {
        return nil, err
    }
    sw, err := base.WithCatalogue(catalogue)
    if err != nil {
        return nil, err
    }
    return sw.Labels([]string{"claim.title", "field.name"}, map[string]string{"name": "Ali"})
}
```

## Use the result

Both examples produce the same dictionary. The unused submit action stays out of the response.

```json
{"claim.title":"Dai la Ali","field.name":"Jina"}
```

Select 1–250 distinct keys. A missing key or placeholder value fails the whole selection. Values are plain strings and are interpolated once. Include the dictionary in an existing authorized response or a static client resource. Render it as text with the platform's normal escaping. Avoid placing personal data in shared caches. No additional public endpoint is installed.

Both packs format dates for TZ, GB or US in the configured time zone. To find the starting year of a July financial year, call `sw.year(instant, 7)` in Node.js or `sw.Year(instant)` on the Go pack configured with `time.July`. The instant 30 June 2026 at 22:00 UTC falls in financial year 2026 in Dar es Salaam and 2025 in New York.

Money formatting accepts integer minor units, a three-letter uppercase currency code and a scale of 0–18. For large Node.js values use `BigInt`. Go accepts `int64`. Invalid codes and scales produce an error in Node.js and an empty string in Go. Validate the actual currency and scale in the business rules before formatting.

## Verify a generated service

With service dependencies on `NODE_PATH`, build the Go CLI and set `KIMEPOP_GUI_TEST_GO` to the absolute binary path. Run `node --test tests/roadmap-services.cjs` and `node --test --test-name-pattern='locale catalogues|reviewed client labels' tests/runtime-tools.cjs`. Run `go test -race ./internal/addons/locale` for the Go package.

On 27 December 2026 the modified working tree based on `768c9690a8487a82fa3ae4458f508e50da8c8d47` passed all four generated-service tests and all five runtime-tool tests with Go 1.26.12 and Node.js 25.9.0. The initial regression checks found missing catalogue methods in both packs. The Go package subsequently passed the race-enabled tests. Generated SQLite services retained their authored JSON through upgrade and regeneration. Direct calls to the generated packs returned matching labels. Separate authenticated requests checked the existing service routes before and after upgrade. These checks cover the API and data files. Client-specific rendering and human translation review remain with each application.
