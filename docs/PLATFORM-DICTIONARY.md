# Trace field dependencies before a migration

Open a Go or Node.js service and choose **Console → Migrations & backfills → Data dictionary**. Search by module, dotted property path, type or referenced module. For example, an array of objects can have a property called `crmSurvey.lines.detail.size`. Select **Open** to focus that property in the field editor.

Choose **Dependencies** to inspect the selected field.

* **Nested properties** lists the immediate children of an object. A child links back to its parent.
* **Reference targets** links to local modules. The separate **References to the … module** section lists fields that refer to records in this module. Those fields do not necessarily depend on the selected property.
* **Uses** and **Used by** trace direct formula inputs, numbering scope and reference matching fields.
* **Index membership** shows the column order, sort directions and uniqueness of visible declared combinations.

Select **Open** inside the drawer to follow a declaration. Browser Back restores the search, page, scroll position and triggering control when the field still exists. Escape closes the drawer. Each list displays up to 25 items at a time.

## Interpret the results

**Saved source** describes the loaded project files. **Draft · not applied** includes edits in the designer. The dictionary reads the active service's public design. It omits protected fields, credentials, fields excluded from lists, private or ambiguous module targets and relationships outside this service. It does not show records, defaults, role grants or expression values. Open another service separately to review its declarations.

An empty result means the active design exposes no matching dependency. Handwritten code, database triggers, physical indexes and other services may introduce additional dependencies. Review migrations and inspect the database separately before applying changes. The dictionary itself never submits a migration, reads a record or grants access to a database.

## Reproduce the browser checks

With Playwright installed and `KIMEPOP_GO` and `KIMEPOP_GUI_TEST_GO` set to the same locally built CLI, run the following from the source root.

```sh
node --test --test-concurrency=1 tests/browser/database-dictionary.cjs
node --test --test-concurrency=1 --test-name-pattern='^connection selection|^Node offline' tests/browser/database-review.cjs
```

The first test file creates disposable Go and Node.js SQLite project sources. It verifies the real review, regeneration and reopen path, then checks field navigation, privacy, draft changes and unchanged saved revisions. It also checks the projection against an in-browser synthetic design with multiple owners. Neither check requires a running database.
