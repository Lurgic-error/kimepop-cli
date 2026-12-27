# Compare saved route grants

Open a saved Go or Node.js service. Under **API documentation → Generated routes**, choose **Permission matrix**. The service can be stopped. In a workspace, open the individual service first.

The matrix reads the selected service's saved declarations and generated policies. It never starts the application, connects to its database, executes project code or changes a role. Unapplied changes in your editor are separate.

## Read the results

Search by module, action, grant, role label or result. Choose a column heading to sort. The matrix starts with every supported route, even when the underlying route list has a filter. **Escape** or **Done** closes it and returns to your route list. Matrix searches and results are temporary.

| Result | Meaning |
| --- | --- |
| Allow | The role covers each listed route grant by its exact name, a resource wildcard or `*`. |
| Deny | The role lacks at least one listed grant. When a records query also requires the module read grant, both must match. |
| Unassigned | No local roles were available to compare. An external issuer may still control the service. |

An explicit empty list in a Go role seed also yields **Unassigned**. The Node.js permission checker requires at least one role when local IAM is installed. Neither checker substitutes another service's roles.

Only the unchanged stock administrator is identified by name. **Role 2** means the second item in the local role seed, regardless of the current sort. Find the file under `internal/modules/roles/seed/roles.json` for Go or `src/modules/roles/seed/roles.json` for Node.js. Custom names and descriptions stay out of the matrix.

Use [Explain access](CONSOLE-PERMISSION-EXAMPLES.md) for a fictional record and actor. Use [Check my access](PLATFORM-GRANT-INSPECTOR.md) for your signed-in account. **Allow** in the matrix grants no rights. Live decisions can depend on the identity provider, tenant, purpose, record, field, workflow, assignment and application rules.

## Review limits

The matrix supports the same top-level business routes as **Explain access**. It omits IAM, child, bulk, audit, file, export, authored handler and advanced policy routes. It excludes deployment views. The local CLIs `kimepop-go permissions matrix` and `kimepop permissions matrix` cover additional declarations and may print custom role names. Use them only in a trusted local terminal.

If the source changed, choose **Refresh API documentation** and open the matrix again. When saved policies disagree with generated routes, review the changes and regenerate the service. The host refuses ambiguous role names, duplicate JSON keys, unsupported role properties and shared seed files. It accepts up to 128 roles, 1,024 grants per role, 1 MiB per seed or registry file and 10,000 displayed decisions.

## Local verification

Point `KIMEPOP_GO` and `KIMEPOP_GUI_TEST_GO` at a local build of this checkout to include both generators. The checks create disposable services and compare the displayed decisions with the actual CLI output.

```sh
node --test --test-concurrency=1 tests/permission-matrix.cjs tests/browser/permission-matrix.cjs
node --test --test-concurrency=1 tests/permission-examples.cjs tests/browser/permission-examples.cjs tests/permission-facts.cjs tests/cli-inspection.cjs
```
