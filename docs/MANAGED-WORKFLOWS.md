# Review a managed workflow from the CLI

Use `kimepop` in a Node.js service or `kimepop-go` in a Go service. Run the commands from the generated service root. These commands inspect and change local source. Restart or deploy the regenerated service separately under your normal approval process.

## Inspect the current rules

```sh
umask 077
kimepop workflow show ticket --managed > ../ticket.workflow.json
kimepop workflow check ticket draft review --managed
```

Keep the exported file private. It contains the declared business rules and permission names. It does not contain live role grants or record data.

`show` writes a versioned JSON document. Its service, module, runtime, source revision, statuses, initial state, managed states and action owners identify the change target. Keep those fields unchanged. A new checkout or a changed spec needs a fresh export. An absent edge makes `check` fail. A present edge reports whether the generic change-status action exists for that destination, which commands can own the edge, the guard and the policy version. The API checks identity, role grants, record scope and policy conditions when someone tries to execute it. The CLI check never grants access.

## Edit and approve

1. Change only `transitions` and `workflowPolicy` in the exported document. An explicit graph includes every declared state. Use an empty list for a terminal state. A null graph represents previously unrestricted transitions. Keep it null or narrow it. Preserve a path to every reachable state and keep all existing action and delivery edges, including paused contracts.
2. Set a positive policy version for a new policy. When changing a policy or its graph, increase the version. Keep all existing rules and guards. You can add rules and guarded edges, require additional evidence, add a missing permission or require a reason. Existing reviewers, deadlines, delegation, calendar and action ownership must remain intact.
3. Decide whether an operator may migrate older records. Omit `migrateFrom` to keep earlier versions blocked. Use the previous version for a reviewed migration path, or 0 for previously unversioned records. The proposal does not migrate any records.
4. Run the preview. Examine the full `before`, `after`, target file and `changed` result. Use the returned `approval` digest only after checking that exact proposal.

```sh
kimepop workflow set ticket ../ticket.workflow.json --managed --dry-run
kimepop workflow set ticket ../ticket.workflow.json --managed --approve "$REVIEWED_DIGEST"
kimepop generate ticket
```

The apply command binds the source and exact proposal bytes. A changed file, stale digest or missing approval stops the write. If the result is unclear, inspect the spec and backup folder before taking any further action. A successful edit prints its original-file backup path under `.kimepop/.gui-backups`. An unchanged proposal writes no backup. A later edit needs a fresh document and approval. CLI backups are independent of GUI save receipts.

Reopen **Workflows** and inspect the guard in the transition editor. Test the regenerated service with allowed and denied identities before rollout. For a permitted policy migration, an independently authorized human with `workflow:migrate` must submit the current status and a reason, without changing the status. The API rejects pending reviews, incompatible recovery states and attempts by the record maker or last editor. Advanced policies may also require a live session. Keep older versions available until migration and recovery have been checked.

## Boundaries and rollback

Use one regular JSON proposal up to 1 MiB. Go editing requires a local, non-composed JSON spec. Node.js requires a single static generated declaration. Explicitly managed states stay protected. Changing action definitions, reopening a restricted path, editing published or scheduled lifecycles, or changing a numbering reservation needs its own source review. Use **Architecture** to review dependencies. This command cannot grant a role, modify a deployed service or replace a custom hook.

To roll back an unshipped change, compare the saved original with the latest declaration. Preserve other edits, restore the reviewed workflow fields and regenerate. If records have already adopted a newer version, rolling source back alone can block them. Prepare a separately approved recovery version and confirm access to the affected records. Never reset stored workflow history to make a check pass.
