# Compare a saved Node.js module

Run `kimepop spec-diff` inside the generated project. Give it a module key and a JSON snapshot from the earlier version. The baseline path is relative to the project root. For example, save the earlier module declaration as `baselines/claim.json` with this content.

```json
{
  "name": "claim",
  "fields": { "title": "string!" }
}
```

Use the complete earlier declaration in a real comparison, including its settings and permissions. Keep the JSON object only. Exclude the CommonJS wrapper, comments, project files and credentials.

```sh
kimepop spec-diff claim baselines/claim.json
kimepop spec-diff claim/line baselines/line.json
```

Node also accepts `claim.line`. Both forms resolve the exact module folder. The selected declaration and the baseline must have the same leaf name.

The command prints a JSON object to stdout. For example, an optional field named `note` produces the following report.

```json
{
  "module": "claim",
  "changes": [{ "path": "fields.note", "change": "added", "compatible": true }],
  "compatible": true
}
```

- Exit 0 means either no changes or only compatible additions. The Go rule accepts an optional new field unless it is conditionally required, unique, a `ref` or computed.
- Exit 1 with JSON means review is required. This includes changed or removed fields, changes inside nested objects, changed composite index order and other module settings. Nested changes appear under their top-level field. No values enter the report. Field and module names remain visible, so keep the output with your project.
- Exit 1 without JSON means comparison failed. Check the input file, module name and diagnostic before retrying.

The command reads a static `module.exports = {...}` JSON declaration and one UTF-8 JSON baseline, each up to 1 MiB. The combined `minLength` padding requested during normalization is limited to 1 MiB per declaration. Use regular files inside the project, with unambiguous keys and no links. Imports, expressions, dynamic project code and external paths are unsupported. The comparison is read-only. It checks declarations independently of database contents. Inspect the migration plan and backfill existing records as needed before rollout.

To reproduce the paired compiler checks with a locally built Go CLI, set `KIMEPOP_GUI_TEST_GO` to its absolute path and run `node --test --test-concurrency=1 tests/spec-diff.cjs`.
