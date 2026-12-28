# Support policy for Go and Node.js

This policy applies to designated lines and covers the generator, shipped runtime, schema format, migration journal and generated administration client. No release currently carries a support promise under this policy. Maintainers must name the owner, supported versions, platforms, first and last support dates and escalation channel in a release record before designating a line.

## Cadence and compatibility

- Review fixes monthly and features quarterly. Nominate one stable minor line each January, after the local release gate and an independent deployment rehearsal. Support each designated line for 24 months, giving consecutive annual lines 12 months of overlap. Publish an explicit exception if a nomination slips.
- Patch releases preserve supported design input, HTTP contracts, migration history and authored extension points. Minor releases may add optional fields, commands or adapters. A default change, incompatible specification, loss of a declared adapter or destructive migration requires a major release and an upgrade guide.
- Announce deprecation with a tested replacement at least two minor releases and 12 months before removal, whichever is later. Backport critical correctness and security fixes to active lines. When a safe fix breaks compatibility, publish the affected versions, mitigation, upgrade path and exception with the advisory. Withdraw a defective build from recommendation and keep its identity in the release history.
- Record exact Go, Node.js, SQL and client-tool versions on each line. Requalify changed dependencies. A passing result for one adapter covers only that adapter and version. Announce end of support 180 and 90 days before the published date.

## Upgrade and recovery

1. Pin the previous CLI, service and administration bundle. Record the source commit, tree, module specifications, migration journal and dependency locks. Back up the database and prove restoration in isolation.
2. Generate a fresh example and an upgrade from each active predecessor. Preview with `upgrade --dry-run`, review authored differences, regenerate and run permission, lifecycle, compatibility, concurrency and recovery checks. Recheck reference targets and index definitions before applying a migration.
3. Follow [local verification](GO-PARITY.md#reproduce-the-checks-locally) and [service qualification](SERVICE-QUALIFICATION.md). Record exact results and exceptions. Keep development, testing and main promotion separate. Obtain deployment approval for the verified tree.
4. Stop writes on a failed integrity check, authorization regression or unreconciled deployment. Reverse only a verified reversible revision. Otherwise restore the matching data and binaries in isolation, reconcile newer writes and replay required outbox deliveries idempotently. Verify reads, permissions and counts before switching traffic.

A support designation requires actual maintenance ownership and a recorded compatibility matrix. The local development examples in [the roadmap](RUNTIME-ROADMAP.md) establish neither.

## Check the release record

Run `npm run support:check -- 2026-12-27` for a UTC calendar date. Omit the date for today. [The release record](SUPPORT-LINES.json) starts empty. No current line has a support designation. For each approved January pair append one object with these properties in chronological order.

| Field | Required content |
| --- | --- |
| go, node | Stable major.minor strings. Both must advance from the prior pair. |
| start | First supported day in January as YYYY-MM-DD |
| owner, contact | Accountable team and escalation channel |
| approval | Path under docs to the signed-off decision and supported platforms |
| evidence | Separate path under docs to the gate results, tested upgrades and recovery evidence |

[The checker](../scripts/check-support.cjs) derives the first unsupported date two years after the start. It reports pending, supported, ending or expired, with the current 180-day or 90-day notice window. It checks the approval fields, evidence digest and recorded compatibility steps. Maintainers review the actual sign-off and must send notices separately.

The compatibility run must start on or after the first supported day and finish before the first unsupported day. Keep the runner's UTC timestamps. Each earlier pair still supported on the new line's first day must appear together in an earlier stage. A Go version from one stage and a Node.js version from another cannot establish an upgrade from that pair. The checker uses the original overlap dates even when reviewing expired lines.

## Compatibility evidence

Run `KP_HISTORY=1 node --test tests/support-lines.cjs` in a checkout containing both historical tags. The [test](../tests/support-lines.cjs) verifies the commits, exports each generator locally, creates a service, adds authored policy code, previews and applies the upgrade, regenerates and runs doctor. The first attempt exceeded the archive buffer. The bounded larger buffer passed for both Node.js tags on 27 December 2026.

| Tag | Checked commit |
| --- | --- |
| v3.3.1 | ad322cd9de6baf5e1b21e4e832930d92f978d6ca |
| v3.3.2 | 91fb4550597f4ad1ff930ab6c844dddbf7341688 |

The [relational tests](../tests/relational-expansion.cjs) cover Go and Node.js development upgrades. The checkout contains no previous designated Go line. Historical tests cannot establish future maintenance or sustained cross-release compatibility.

The 28 December local review records a further upgrade and recovery exercise, both pinned tag checks, and the checks for overlapping support windows. The release record remains empty.

### Replay available development history

The local report records three distinct source snapshots per runtime at development base `768c9690a8487a82fa3ae4458f508e50da8c8d47` with local changes. The first two were local development copies from 24 December. The final snapshot was taken during work on 27 December. All three identified themselves as Go 0.5.0-dev and Node.js 3.3.2. These labels do not identify three stable releases.

On SQLite, each service retained its original record ID and authored hook or policy through both upgrade previews, upgrades and regenerations. Version and quantity advanced from 1 to 2 to 3. Each service denied a write to a read-only principal and rejected an incorrect version. Integrity and foreign-key checks passed. Restarting the original build against its matching backup returned the original record at version 1. These results cover the selected local snapshots only.

To repeat with trusted, locally available copies in chronological order, use a new output path. The [runner](../scripts/support-history.cjs) adds the current checkout as the last stage, requires the local Go module cache and project test dependencies, and runs the supplied generator code. It records hashes, versions and outcomes. It removes the disposable services and databases. The hashes identify the run even when the original copies are unavailable.

```sh
node scripts/support-history.cjs history.json /path/to/oldest /path/to/next
KP_HISTORY=1 node --test tests/support-lines.cjs tests/support-history.cjs
```

For a future designation, the evidence file must contain the history report. The approval JSON must name the same owner, contact, start, go, node and evidence as the line, state an approved decision in `decision`, and bind the exact evidence bytes in `sha256`. Maintainers review the sign-off, supported platforms and full gate results separately. A file digest establishes which evidence was reviewed. It cannot authenticate an approver. The checker rejects a development build, a repeated or descending version, an unrelated target line, or missing recovery evidence. No approval was created in this exercise.
