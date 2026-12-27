# Record access in Node.js

Use **Module permissions → Record access → Edit record access** for a top-level business module. An ordinary module offers **Creator only**. A guarded workflow offers **Creator and assigned staff**. Review access and apply it to the draft. For an existing project, **Review changes** shows the affected source before **Apply changes** writes it. For a new project, download the generated service and inspect its module spec.

The option adds a server check. It grants no role, changes no existing creator and performs no data migration. Before rollout, verify the issuer uses stable, distinct subject IDs for this service. Check that old records carry the intended creation identities. Missing or malformed creation identities deny access, even to a caller who holds an assignment.

## Who can do what

| Policy | Required in addition to authentication and the route grant |
| --- | --- |
| No declaration | Existing application policies continue to apply. |
| `creator` | The authenticated ID must equal `createdBy.userId`. A service identity owns its own writes. |
| `assigned` | Every caller needs the exact `workflow:human` grant. The creator can access the case. A different person also needs `MODULE:assigned:RECORD_ID` for that exact case. |

For example, a reviewer opening claim `c42` would need the claim read permission, `workflow:human` and `claim:assigned:c42`. A wildcard cannot stand in for a human or a case assignment. The caller needs separate authority for each action. An assignment cannot override a project policy, a protected field, a review decision or a separation-of-duties rule. A workflow task assignment does not issue record grants.

The trusted issuer supplies the grants. The console does not mint per-record assignments. Use an issuer that can express exact record grants. A static signed credential retains its claims until it expires. Removing a grant from a later credential does not invalidate credentials already issued. Use a supported live issuer and revocation checks where immediate removal is required. An issuer or admission profile that cannot issue these grants will deny access. Never use a shared development identity to test separation between users.

For a Node.js service with an external provider, use [reviewed assignment checks](PLATFORM-OIDC.md#assigned-records-in-nodejs). The operator names each eligible module. A developer reviews those modules and their operations in **Environment → OpenID Connect**. Both the signed token and current issuer response need to confirm the human and each assignment. Keep the `service:` subject prefix reserved for machine identities.

## CLI examples

```sh
kimepop add-module note --fields 'title:string!' \
  --module-options '{"recordScope":"creator"}'

kimepop add-module claim --fields 'quantity:integer!' --statuses 'draft,submitted' \
  --module-options '{"recordScope":"assigned","transitions":{"draft":["submitted"],"submitted":[]},"workflowPolicy":{"version":1,"guards":[{"from":"draft","to":"submitted","permission":"claims:submit"}]}}'
```

In an existing project, review the same property in `src/modules/<module>/<module>.spec.js`, then run `kimepop generate`. The generated model carries the check independently of the editable `policies` folder. Keep existing authored checks in place. The signed-in route filters data before paging and counting. Reports and CSV exports use those same pages. A changed report scope requires running the report again.

The Node.js policy uses the generated durable journal. The Go history API and shared registers have their own declarations. See [the Go documentation](GO.md) and [workflow safeguards](PLATFORM-WORKFLOWS.md).

## Compatibility and recovery

- Private creator records exclude shared workflows and custom actions. Assigned records require a guarded workflow, with only record commands. Creation provenance and assignments cannot be edited as ordinary fields. Rename conflicting `ownerId`, `assigneeId`, `assignment` or `assignedTo` fields before adopting the managed policy.
- Keep scoped records at the top level. Use a checked reference to a readable target, restricted deletion and no copied fields. Each link needs current target access. A scoped referrer can prevent deletion without revealing private row counts. Move nested routes, bounded hierarchies and synchronized copies out of the policy boundary before enabling it.
- Bulk changes accept up to 100 distinct IDs under this policy. A mixed-visibility selection fails before the first row changes. Individual row writes still use their normal version, authorization and audit checks. Separate business failures during a bulk operation can require reconciliation. Verify the receipt and current record before retrying.
- Raw database access, manually authored database queries, external reports and custom exports require independent authorization. Keep the generated repository in the request context. A direct call with no authenticated principal fails closed.
- An older project may need `kimepop upgrade --dry-run` followed by a reviewed `kimepop upgrade` and regeneration. The managed launcher rejects missing or mismatched policy code. The console keeps a saved scope locked. Review source, the issuer and any existing assignments before changing that boundary.
- Preserve a known-good copy of the service, source revision and data backup. If rollout fails, stop the affected service and restore a verified version that enforces the required access. Keep it unavailable until a creator and an unrelated peer produce the expected distinct outcomes. Restoring an older, more permissive build can expose private records.

## Local checks

Run from the repository with the generated-service dependencies installed. Use synthetic local application and console homes.

```sh
KP_OPERATIONS_LIVE=1 node --test --test-concurrency=1 tests/record-scope.cjs
node --test --test-concurrency=1 tests/browser/record-scope.cjs
```

For a private database run, set `KP_PRIVATE_SCOPE_DB` to `postgres`, `mysql` or `mongodb` and run the first command with `--test-name-pattern='scope protects|scoped bulk'` before the test path. The helpers create temporary databases. PostgreSQL needs a local binary directory in `KP_PRIVATE_PG_BIN`, MongoDB needs a local executable in `KP_PRIVATE_MONGOD` and MySQL uses the already installed `mysql:8.4` Docker image.
