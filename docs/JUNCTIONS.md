# Link two modules through a junction

Use a junction when each connection needs its own record. For example, a
member can belong to several groups. A membership can carry notes, and the
same member and group should have only one membership.

## Add the module

Run the command for your project from the owning service folder. Both
`member` and `group` must already exist in that service. Each must be a
business module with an enabled Find operation.

```sh
# Node.js
kimepop add-module membership --junction member,group --fields notes:string
```

```sh
# Go
kimepop-go add-module membership --junction member,group --fields notes:string
```

Both commands accept the `m` alias. In Node.js, add `--dry-run` to preview
the generated files. Use the module keys as arguments. The generator names
each field after its target’s singular name, including any singular override.
If a name is already in use, choose a different extra field or review the
target declarations. A junction creates a new module. You can add ordinary
fields and indexes alongside its unique pair index.

## Review the contract

Open the service in **Schema**. Check that both references are required and
locked after creation. In **Indexes**, review the unique index containing
both links. The pair also appears in the CLI and saved design as explicit
field options and an index. The Go source uses `immutable: true` and Node.js
uses `updatable: false`. Both retain `authorizeLink: true` and restrict
archive and deletion. The check applies to the declared pair. Existing
ordinary references keep their configured behavior. Independent Go
`authorizeLink` references are described in [the Go guide](GO.md).

In Node.js, use an ordinary reference for a related status rule such as
`@related.prior.status`. The rule reads its operand before persistence.
The two junction links are checked inside the write transaction, so they
cannot supply that operand.

For an existing project, review **Upgrade framework** first if prompted.
Review the source changes and keep a backup. Adding a module changes source
files. Review the [migration plan](GUI.md#guided-field-migrations) against
the correct service database, apply the approved migration and verify it
before accepting writes. A duplicate blocker needs a separate data decision.
Rehearse recovery on a copy first. Changing either target of a saved link or
removing its uniqueness check requires a reviewed source and data migration.

## Create a connection

Send both target IDs in the new membership. For the default names,
`POST /api/v1/memberships` accepts the following shape.

```json
{
  "member": "<memberId>",
  "group": "<groupId>",
  "notes": "Workshop registration"
}
```

The caller needs the membership create grant and read access to both
target records. A missing, archived or inaccessible target fails without
returning its details. Duplicate pairs conflict. A caller with update
access can edit notes, while the pair stays locked. Active links block
target archive and deletion. Review dependent records and their history
before planning any removal.

The managed stores enforce these rules in generated service writes.
A junction does not grant cross-service access or convert a document
store into native SQL tables. Use a versioned service contract when
the targets live in separate services.
