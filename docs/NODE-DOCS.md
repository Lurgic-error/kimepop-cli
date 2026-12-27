# Export a Node.js service’s API reference

In the console, open a saved service. Choose **API documentation → Export docs → Prepare ZIP**. Check the selected service and public prefix, then choose **Download ZIP**. The archive contains `docs/_generated/openapi.json` and `docs/_generated/API.md` for all eligible saved modules. Downloading leaves existing files in your service untouched. You can prepare the reference with the service stopped.

To send a live request, open **Server**, start the project and follow its **Swagger UI** link. Use the port shown for the current run. The managed address can change after a restart.

## Write the files from the CLI

Open the root of a trusted, generated service. In a multi-service project, choose the service folder first. Run the preview to check the route count, public prefix and two destination files.

```sh
kimepop docs --dry-run
kimepop routes
kimepop docs
```

The preview checks the source declarations, generated annotations, permissions, actions, module mount names and ownership of existing outputs. It works before dependency installation. Export requires the service’s local, pinned `swagger-jsdoc` dependency. Use the reviewed lockfile and `npm ci` when available. The exporter never runs npm or the service and needs no database connection.

Open `docs/_generated/API.md` for the method, path, owning module, operation ID and declared route grants. A plus sign means the request needs both permissions. For example, a projected record query needs the custom action permission and the module read permission. Check `kimepop permissions matrix` for declared role grants. Identity, tenant, row and field checks, lifecycle conditions and authored policies can impose further restrictions at request time.

Use `docs/_generated/openapi.json` with your API tools. The contract uses the same OpenAPI loader and Swagger annotations as the generated service, including its documented IAM operations. Login and refresh keep their own credential requirements. The server URL `/` is relative to the running service. Do not send credentials to a server selected by an untrusted document.

## Compare a baseline before release

Keep a copy of the accepted `docs/_generated/openapi.json` outside the generated output directory. Use the same API prefix for both revisions. After updating and regenerating the service, compare the current source directly against that copy.

```sh
kimepop api-diff ../baseline.json
```

The command uses the same verified loader and local parser as `kimepop docs`. It rebuilds the current contract in memory, leaving the saved export and baseline untouched. You can compare the previous export in place with `kimepop api-diff docs/_generated/openapi.json` before refreshing it.

| Output | Meaning | Exit status |
| --- | --- | --- |
| `# API changes` alone | No compared wire keys changed | 0 |
| `+` | Added operation, schema or field | 0 for additions only |
| `~` or `-` | A compared entry changed or disappeared. Review compatibility before release. | 1 |
| Error without a report | Baseline, project or parser checks failed. Correct the input before comparing. | 1 |

For the same report on a Go service use `kimepop-go api-diff ../baseline.json`. Both comparisons check method and path, operation ID, explicit `x-permission`, operation security, parameters, request bodies and responses. They also compare component schema types, required lists, enums and immediate field definitions. The report lists changes and removals first, followed by additions. Object key order is immaterial. Array order matters.

Review permissions separately with `kimepop permissions matrix`. The Node.js generator describes route permissions in operation prose. A change only to that prose does not appear in the wire comparison. The report ignores operation summaries and descriptions, top-level server settings and each field’s immediate description and example. Descriptions nested in a response or request body still participate. This comparison does not determine client compatibility or prove authorization.

Use generated OpenAPI 3 JSON with explicit paths. Each document must fit within 8 MiB, 100 container levels and 131,072 object keys. The Node.js command requires a regular local UTF-8 baseline file. It rejects links, ambiguous keys, malformed containers and unsafe labels. It compares reference strings without opening them. Only operation, schema and field names appear in the report. Review these names before sharing. Arbitrary third-party OpenAPI extensions and complete OpenAPI validation are outside this comparison.

## Compare with the running service

1. Select the same launch profile. The process `API_PREFIX` overrides the local `.env` setting. The default is `/api/v1`. Isolated tenant and OpenID Connect deployments ignore the local file. Supply only the public prefix needed for the export.
2. Open **Server → Swagger UI** for the intended running service. Compare `/docs.json` or `/openapi.json` with the exported JSON. The service builds its contract at startup. An earlier running revision can differ from the working copy.
3. In **API documentation**, find the same method and path and use **API testing** for a read with a suitable test account. Swagger and the console maintain separate authorization state. See [API testing and recovery](PLATFORM-API-STUDIO.md).

For fields, status rules, relationships and events, review the module’s generated `src/modules/<module>/docs/API.md`. Its examples use the default prefix. To change a declaration, review `kimepop generate <module> --dry-run`, regenerate the reviewed module and rerun `kimepop docs`. For a Go service use `kimepop-go docs` and `kimepop-go routes`.

## Compatibility and recovery

- Export supports static generated module declarations, the stock documentation loader and supported annotations. It checks the exposed module routes against the permission inspector. Custom application middleware and dynamically installed routes require separate live verification. The command leaves application hooks, module specs and per-module material untouched.
- For older projects inspect `kimepop upgrade --dry-run` before applying an upgrade. Review authored loader changes separately. If the service uses its own loader or extra Swagger sources, use its own running documentation until the source differences are resolved.
- Export runs the installed parser in a bounded subprocess with the public API prefix and a private copy of the verified loader and annotation files. Use trusted dependencies. The service’s JavaScript specs, application entry point, database configuration and package scripts are never imported to build the contract.
- The two generated files belong together. Normal repeats leave identical content alone. During refresh the source is checked again and the shared project writer backs up replaced files under `.kimepop/.gui-backups`. If either output was edited or removed, preserve both files before moving them aside and rebuilding. When interrupted, inspect the backup and both outputs together.
- Review descriptions and examples before sharing documentation. Keep generated files private unless publication has been separately approved.

## Local verification

The live tests need the dependencies used by the generated SQLite service available to the local verifier. They create disposable services, bind ephemeral IPv4 loopback ports and use synthetic credentials.

```sh
KP_OPERATIONS_LIVE=1 node --test --test-concurrency=1 tests/node-docs.cjs
KP_OPERATIONS_LIVE=1 node --test --test-concurrency=1 tests/node-api-diff.cjs
node --test --test-concurrency=1 --test-name-pattern='^Node permission' tests/cli-inspection.cjs
```

Set `KIMEPOP_GO` to the local Go CLI executable to include the optional comparison of native and shared reports on the same generated service.
