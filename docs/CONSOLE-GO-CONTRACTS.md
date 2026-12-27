# Work with local Go contracts

Open a saved standalone service with modules. In **Console → API & records
→ API documentation**, choose **Export client** for Go or **Export docs** for
Node.js, then **Go contract tools**. Install the matching Go CLI outside the
project. Use an absolute path in `KIMEPOP_GO` if needed. The API
server can stay stopped. The tool uses only the files you choose, regardless
of the route filter. To package all the saved Go service modules, choose
[SDK or Test kit](CONSOLE-CLIENT-EXPORTS.md) instead.

| Tool | What to choose | What happens |
| --- | --- | --- |
| **Generate** | One OpenAPI 3.0, 3.1 or AsyncAPI 2 document | **Prepare ZIP** creates typed Go interfaces and models, validation helpers, a test and a status fixture. Review the file count and size, then choose **Download ZIP**. |
| **Compare** | The previous and candidate documents in that order, using the same format and version | **Check compatibility** runs the Go compiler. A removed or changed path or channel, or changed authentication, is incompatible. New paths or channels alone are compatible. This check compares definitions after expanding local schema references. |
| **Merge** | Two OpenAPI files with separate paths, matching versions and security, and compatible component groups | **Prepare JSON** combines paths under the first document's metadata. Review the result size, then choose **Download JSON**. |

Use only public, structural UTF-8 JSON up to 256 KiB per file. Keep credentials,
personal data and confidential identifiers out of **all** names, descriptions
and enum values. The console rejects examples, defaults, server addresses,
unknown extensions, many sensitive names and references to other files. It
cannot determine whether every label is safe to share.

For a first run, save this synthetic file as `counts.json` and choose
**Generate**.

```json
{
  "openapi": "3.1.0",
  "info": { "title": "Counts", "version": "1.0.0" },
  "paths": {
    "/counts": {
      "get": {
        "operationId": "listCounts",
        "x-permission": "counts:read",
        "responses": {
          "200": {
            "description": "OK",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "required": ["count"],
                  "properties": { "count": { "type": "integer", "minimum": 0 } }
                }
              }
            }
          }
        }
      }
    }
  }
}
```

## Supported profile

Use short public labels, unique Go-compatible operation IDs and simple
structural types. The console supports up to 128 paths or channels per
document, object properties, arrays, scalar types, numeric and length bounds,
and identifier-like string enums. A media, parameter or event payload schema
can use a single reference to `#/components/schemas/Name`. Component schemas
must be inline. For HTTP, use JSON bodies, one success status per operation,
and optional bearer or mutual TLS declarations with empty scope lists.
The `x-permission` field labels the required capability. It never grants it.
For AsyncAPI, use publish or subscribe operations with a message payload.
Use the local CLI directly for other profiles it supports.

## Local access and recovery

This is a trusted local console operation. The browser checks files on
selection. Only starting an operation sends the selected content to the local
host. It checks the service revision and session and uses the installed Go
CLI outside the service. It gives the compiler a private temporary directory
with fixed filenames and no service code, account seeds or project settings.
Nothing executes a generated package, calls a service or changes a project.

Each run has a 30-second limit. Results have a 2 MiB limit. The ZIP contains
only `contracts_gen.go`, `contracts_gen_test.go`, `validation_gen.go`,
`check_gen.go` and `fixtures.json`. The host verifies the reviewed helper
versions and removes temporary files on exit. Use a matching CLI and console
if a helper version differs.

**Hide** or **Escape** keeps pending work and prepared results on this page.
Return through **Go contract tools** to continue or cancel. Canceling drops
the attempt, even if a response arrives late. Switching tools clears the file
selection. Leaving API documentation clears local selections and results.
If the project or session changes, reopen it and prepare a fresh result. No
download starts automatically. Remove an unwanted download locally.

## Reproduce the local checks

Use the matching Go CLI and the repository's browser test dependencies. The
checks create synthetic services and compare downloads with independent
`kimepop-go contract generate`, `contract diff` and `contract merge` runs.

```sh
export KIMEPOP_GO="$(command -v kimepop-go)"
export KIMEPOP_GUI_TEST_GO="$KIMEPOP_GO"
node --test --test-concurrency=1 tests/contract-tools.cjs tests/browser/contract-tools.cjs
```

## Use the Node.js launcher

From a saved standalone service root with modules, use project-relative file names without links. The same structural limits and local compiler apply.

```sh
kimepop contract generate counts.json contracts.zip
kimepop contract diff previous.json candidate.json
kimepop contract merge counts.json orders.json
```

**Generate** publishes a new ZIP at the service root. Each existing destination is preserved. Extract the five files together in an empty package in the receiving Go module. **Diff** returns a nonzero status for incompatible contracts and input errors. **Merge** prints the merged OpenAPI JSON. The original documents and service remain unchanged. Refresh the console after creating a file. The native Go CLI supports generation into a new directory. Service SDK and test kit generation still require a Go service.
