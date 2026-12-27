# Field permissions and masks

A generated API can let a reviewer see a claim without granting access to its full account number. The reviewer can still edit its public title. A separate grant permits changes to the account number.

## Declare the field

Use the authored module spec in the service that owns the record. Go reads the module's `.spec.json` file and Node.js reads its `.spec.js` file. Add a field like this to `fields`.

```json
{
  "account": {
    "type": "string",
    "classification": "restricted",
    "readPermission": "claim:viewPrivate",
    "writePermission": "claim:changePrivate",
    "mask": "last4",
    "inList": false
  }
}
```

The shared scalar types are `string`, `email` and `phone`. Use `pii`, `confidential` or `restricted` as the classification. A named write grant is required. Use distinct, explicit business permissions in `resource:action` form. The normal route, record and tenant checks still apply.

| Setting | Result on an authorized record |
|---|---|
| An exact read grant | The standard detail API returns the value. A list can include it when `inList` allows it. |
| Missing read grant | `last4` shows four asterisks and at most the last four Unicode characters. Values of four or fewer characters remain fully masked. `redact` shows four asterisks. With no mask the key is omitted. |
| No `readPermission` in the spec | No principal receives the full value from the standard API. |
| `inList: false` | The list omits the key for everyone. |
| A write grant alone | Creates and replacements can supply the value. Write responses omit it. |
| A route or wildcard grant alone | No permission to reveal or change a protected value. |

A child module owns its own declarations. A parent grant does not implicitly extend to its children. A child may refer to the same explicit grant if that is a deliberate policy decision. Declare a protected scalar on the child itself. The generated access boundary does not support classifications inside object properties or on arrays. Use a separately protected record for those cases.

Classification limits disclosure at the application boundary. Storage still contains the supplied scalar. Use the dedicated `encrypted` field type when the requirement is encrypted storage. Its separate write-only contract does not expose a decrypted value through the generic read API.

## Use the console

1. Review the authored declaration and regenerate the service. If the generated runtime is older, review an upgrade first. For an embedded IAM module, regeneration adds the named field grants to the generated role registry. For an external identity service, review the consumer permission catalogue and the issuer's assignment policy separately.
2. Grant normal route access and only the named field permissions needed by each role. Refresh the session after changing grants. With an externally issued token, check the issuer, audience, scope and permitted grant mapping.
3. Open **Console → Records** and choose the module. The editor uses blank, masked inputs even for a principal with full read access. Omit optional protected values on creation when they are unnecessary. On an edit, leave those inputs blank to keep their saved values. Enter replacements only when intended, review the names, then confirm. A missing field grant is a denied write.
4. Verify a public-only change and a denied protected change against the saved record using separate limited and authorized sessions. Check exported files and activity records for absence of protected values. Use the API on an authorized client when a full field read is required.

The design editor preserves existing declarations on unrelated edits. The editor blocks renaming or removing a protected field because stored values can outlive a schema change. Review a data migration, retention and restoration plan in the owning service before retiring such a field.

## Check the installed runtime

Generation checks for the expected field protections in managed runtime source. For a rejected project, review `kimepop-go upgrade --dry-run` or `kimepop upgrade --dry-run` in a disposable copy. Reconcile authored changes before approving an upgrade. Regenerate, rebuild and restart the service. Test an allowed and a denied request against the restarted instance.

These compatibility checks cannot certify custom code or a previously started server. The console also blocks Node.js record writes when it detects a mismatch between the declared policy and generated field metadata. A matching file on disk cannot establish which build is listening.

## Upgrade and recover an older Node.js project

An earlier generator could silently lose these declarations during normalization. Upgrade before exposing a service that relies on them. The CLI refuses to generate classified modules against an incompatible managed runtime. This refusal cannot reconstruct a field declaration that has already been erased.

1. Stop or isolate the affected service until verified. Preserve a protected backup of the database, the entire project, the generated files and the last reviewed role definitions. Record the service revision and migration state. Keep sensitive values out of reports.
2. Compare the **authored** spec, including child modules, with a trusted pre-change revision or backup. Restore the exact classification, read and write permission names, mask and list preference from that trusted source. Do not infer grants from current records. If the approved declaration is unavailable, keep access disabled pending owner review.
3. In a disposable copy, run `kimepop upgrade --dry-run` and review the framework changes. The existing-project upgrade review in the console provides the staged alternative. Back up authored code and reconcile modified runtime files. After approval run `kimepop upgrade` and `kimepop generate` in the copy. Inspect the generated validators, schema, role registry, public API documentation, custom controllers, policy and event handlers. The upgrade does not rewrite previously exported files or historical events.
4. Rebuild and restart the copy. Use synthetic values to verify positive and negative access, alias and child routes, partial edits, mixed batches and exports. Check custom queries, reports, imports and external consumers separately. Review historical logs, exports, backups and client caches under the project's incident process if earlier disclosure was possible.
5. Promote only the reviewed, verified revision through the normal release process. A rollback must retain field restrictions. If the earlier runtime cannot enforce the approved policy, keep the service isolated and restore a verified compatible backup.

The Node.js generator rejects combinations that lack a safe field boundary, including searchable or indexed classified fields, classified lookup labels or copies, automatically derived values and classified inputs to custom actions. Declared custom application code and direct database access remain separate trust boundaries. Bulk field grants are checked before any item is applied. Other bulk failures retain the existing operation-specific transaction semantics.

## Reproduce the acceptance checks

Run locally from the repository with project dependencies and the matching Go CLI in `KIMEPOP_GUI_TEST_GO`. The optional browser run requires the installed Playwright browser. Use a private evidence directory for `KP_EVIDENCE`.

```sh
node --test --test-concurrency=1 --test-name-pattern='^(go|node) ' tests/field-visibility.cjs
KP_FIELD_BROWSER=1 node --test --test-concurrency=1 --test-name-pattern='^browser' tests/field-visibility.cjs
```

The default requests use fresh SQLite services. To exercise both runtimes on a single other engine, set `KP_PRIVATE_FIELD_DB` to `postgres`, `mysql` or `mongodb`. Use each engine separately. The PostgreSQL fixture needs `KP_PRIVATE_PG_BIN`, the MongoDB fixture needs `KP_PRIVATE_MONGOD`, and the MySQL fixture needs a local Docker daemon and the existing `mysql:8.4` image. The fixtures create isolated loopback databases with generated credentials and refuse arbitrary database URLs.

```sh
KP_PRIVATE_FIELD_DB=postgres node --test --test-concurrency=1 --test-name-pattern='^(go|node) field permissions' tests/field-visibility.cjs
```

Only the cross-engine request test uses the selected database. The focused upgrade, registry, editor and mixed-batch fixtures remain SQLite checks. Review the executed test counts and skips separately for each runtime.

## Verified scope on 24 December 2026

Each database ran one generated-service request test per runtime with synthetic data. All six passed with zero skips.

| Isolated database | Go | Node.js |
|---|---|---|
| PostgreSQL 16.16 | Passed | Passed |
| MySQL 8.4.13 | Passed | Passed |
| MongoDB 8.0.10 private replica set | Passed | Passed |

The tests exercised authorized and limited access to parent and child records, lists, masks, omitted keys, rejected protected sorting, denied writes, public edits that preserved private values and confirmed replacements. They checked stored audit events for disclosure. The export checks used a Go CSV export and a Node.js record audit export. The Node.js test also checked public API documentation for private response fields and examples.

Separate local checks covered SQLite services, Node.js mixed batches, the record editor, an older Node.js runtime upgrade and a standalone Node.js IAM issuer with its own database. Both generators had source review and grant catalogue checks. The Go stale-runtime safeguard passed `go test -p=1 -count=1 -run '^TestClassifiedFieldsRequireManagedAccessChecks$' ./internal/scaffold` and was then included in a rebuilt Go CLI. The repeated live checks passed on all three engines for both runtimes. The earlier run remains separate evidence for the previous build.
