# Native tables in generated Node.js services

Use SQLite or PostgreSQL and a dedicated database per owning service. Start with the reference target. In a new service, declare each participating module with the same storage option.

```sh
kimepop new inventory --db sqlite
cd inventory
npm install
kimepop m warehouse -f 'title:string!' --module-options '{"storage":"relational"}'
kimepop m item -f 'warehouse:ref(warehouse)!,label:string!,units:integer!,active:boolean' --module-options '{"storage":"relational","indexes":[{"fields":{"warehouse":1,"label":1},"options":{"unique":true}}]}'
kimepop migrate diff --json
kimepop migrate create initial
kimepop migrate plan
kimepop migrate apply
kimepop migrate verify
```

Review the changes before applying. Supply the generated service's database and authentication settings separately. The standalone `npm run migrate` command only bootstraps the envelope store. Native modules require the reviewed revision chain.

For an existing service, save and back up the matching source and database first. Stop writes. Run `kimepop upgrade --dry-run`, review the preview, then run `kimepop upgrade`. Add `storage: "relational"` to each participating module spec and run `kimepop generate`. Use `kimepop migrate check` to validate application fields. Use the same diff, create, plan, apply and verify sequence with a new revision name. Existing orphan references, duplicate keys and invalid columns block the database backfill. Table creation, backfill and revision recording share one SQL transaction.

## What the service stores

- `kp_native_item` stores a unique public item ID, one typed column per public field and a foreign key to the envelope. The database enforces required columns, enum choices, declared uniqueness and composite indexes. The model validates the remaining business rules. PostgreSQL uses BIGINT for integers and NUMERIC for exact decimals. SQLite uses strict tables and preserves exact decimal strings as text.
- A checked public scalar reference with restricted deletion points directly at its target's unique public ID. Both modules must use native storage. Self references are supported. Cycles spanning modules are refused during installation. A reference explicitly permitting dangling links has no target foreign key.
- The owning `kp_documents` row retains the complete application representation, including metadata, protected fields and exact wire formats. Each insert or payload update triggers a native projection in the same transaction. Envelope deletion cascades to its projection, subject to inbound references. This also covers supported maintenance writes. Writing directly to the projection is unsupported.
- The generated repository reads the joined `kp_read_item` view. SQL can narrow supported scalar equalities, integer ranges and typed membership lists with a combined budget of 500 membership parameters. It checks projection consistency before the repository applies all predicates and permissions. Unsupported comparisons fall back to application filtering. Full sorting, pagination and remaining predicates still operate on bounded candidate sets in memory. Protected fields stay outside the native tables. Only the owning service and its authorized maintenance operators may access the underlying tables and views. The joined view includes the private envelope.
- Startup and verification check the applied revision, live column, constraint, index, trigger and view definitions and envelope consistency. A lost trigger or inconsistent projection requires recovery. Use the database owner's dedicated schema, stable search path and least-privilege service credentials.

This example checks the physical relationship in the private synthetic inventory fixture. Use generated, permission-checked handlers for application reads.

```sql
SELECT w.title, i.label, i.units
FROM kp_native_item AS i
JOIN kp_native_warehouse AS w ON w."warehouseId" = i.warehouse
ORDER BY w.title, i.label;
```

## Limits and recovery

Choose 1–40 fields including at least one public scalar. Supported projected types are string, text, enum, integer, number, boolean, dateOnly, timestamp, uuid, ref, currency, country, ulid, decimal and percentage. Omit arrays, formulas, copy fields and reserved names. Names must remain distinct without case. The collection name may contain up to 45 letters and digits. Simple declared indexes can use up to eight projected columns and ascending or descending order. The database generates physical index names. This mode excludes IAM, MongoDB and MySQL.

The duplicate envelope trades storage space and trigger cost for compatibility with existing audited writes, recovery and upgrade tools. The migration command refuses silent replacement of an installed native layout or removal of an installed projection. For an incompatible shape change use a separately reviewed migration or restore a verified, matching source and database snapshot to an isolated destination. Reconcile writes since the backup and verify before switching traffic.

## Verification and restore

Use the native backup tool for a complete snapshot. A copy receipt only establishes the checks performed by the backup command. Verify the restored database independently with `kimepop migrate verify` and a generated service restart before accepting it. A data-only export of envelopes cannot restore the trigger definitions, native tables and views. Preserve the revision chain. The startup check binds each live schema fingerprint to the exact generated declaration, detects unexpected native markers and compares the join against every envelope. Changed database rendering of catalogue definitions across major versions can require a reviewed migration.

Run `node --test tests/node-relational.cjs` with generated service dependencies in `NODE_PATH` and a local PostgreSQL bin directory in `KP_PRIVATE_PG_BIN`. Missing prerequisites skip the corresponding live case. The test exercises synthetic HTTP requests, an authored policy through upgrade and regeneration, rollback of an orphaned backfill, a concurrent duplicate, joined values after PATCH, physical constraints and disabled or missing trigger detection.

Set `KP_RELATIONAL_BACKUPS=1` and put matching PostgreSQL client tools on `PATH` for a PostgreSQL backup and restore rehearsal. SQLite always exercises a separate copy on a supported Node.js release with built-in SQLite backup support. The local PostgreSQL 17.12 client tools failed to restore to a 16.16 server. Matching 16.16 and 17.12 client/server pairs both passed the copy, independent verification, startup and joined-row checks. The tests also reject regenerated sources that remove a native column, an index or the storage option.

## Expand related records over HTTP

After creating the inventory example, add the following property to the item spec in `src/modules/item/item.spec.js`.

```js
relations: {
  location: { module: "warehouse", via: "warehouse", forward: true, fields: ["title"] }
}
```

For the reverse direction, add this property to `src/modules/warehouse/warehouse.spec.js`.

```js
relations: {
  stock: { module: "item", via: "warehouse", fields: ["label", "units"], limit: 10 }
}
```

Run `kimepop generate` for the whole service and restart it. Adding these names leaves the database layout unchanged. On an older generated project, upgrade the core first. For a new module the same declarations work inside the JSON passed to `--module-options`. Both the list and detail OpenAPI operations describe their names in `x-kimepop-relations`.

* `GET /api/v1/items?expand=location` adds `relations.location` to each row. Its `items` contains at most one warehouse ID and title.
* `GET /api/v1/warehouses/{warehouseId}?expand=stock` adds `relations.stock` with the visible count and up to ten matching items in public ID order. Each item contains its ID, label and units.
* Missing links, archived rows and invisible targets contribute zero to the count. The response for an empty relation is `{"count":0,"items":[]}`. Omitting `expand` preserves the ordinary response.

Declare up to 16 names on a top-level relational module. Request up to five distinct names in one comma-separated `expand` parameter. Repeated or unknown names return 400. Choose public list fields only, including a checked scalar reference on the owning side. Protected fields, conditional fields and input-only fields cannot be selected. A reverse relation returns 25 items by default with a configurable limit of 1–100.

The generated route requires read access on both modules. A missing target grant returns 403, even for an empty source page. The service runs the target list use case under the caller's record scope before counting and joining. Both reads and the version-checked SQL join share a transaction. This can serialize with writes. Narrow the source page when a relation matches more than 250 visible records. The service returns 400 instead of reporting a truncated count. Use the standard authentication, authorization and controller callback on both modules. A target with additional list or find route middleware is ineligible for automatic expansion. Keep visibility rules in the shared record policy used by the list and find use cases.

Run `node --test tests/relational-expansion.cjs` with the generated Node.js dependencies on `NODE_PATH`, `KIMEPOP_GO` pointing at the built Go CLI and `KP_PRIVATE_PG_BIN` pointing at local PostgreSQL server tools. Set `KP_RELATIONAL_BACKUPS=1` and use matching client tools to include restores on PostgreSQL. Go backup and restore require local Unix sockets. Both SQLite runs always restore to a separate file. The checks compare the same authenticated HTTP requests before and after upgrade, regeneration and recovery.

### Local verification on 27 December 2026

The working tree based on `768c9690a8487a82fa3ae4458f508e50da8c8d47` passed all five expansion cases with synthetic fixtures. Go 1.26.12 used SQLite 3.54.1. Node.js 25.9.0 used SQLite 3.53.2. Both used PostgreSQL 16.16 with matching backup clients. The initial Node.js checks exposed a lost declaration and a rejected CLI option. The first Go recovery attempt assumed a JSON receipt and used a TCP connection. The corrected fixture verifies the digest against the backup bytes and uses a private Unix socket for Go maintenance. Each restored service passed the same authenticated reads, permission denials and record scope checks. This run covered local recovery only.

## Join two approved pages in SQL

Use `joinRelated` inside a service use case. Authorize list, detail, tenant, purpose and individual field access on both sides before calling it. Obtain the two arrays through the normal service policies in the same request. Never pass body data, request-provided models or client-selected field names as trusted projections. The helper checks the stored relationship and versions. It cannot establish whether the caller is authorized to obtain either input.

For the inventory service above, a project-root module can use the following function.

```js
const { joinRelated } = require("./src/core");
const { itemModel } = require("./src/modules/item/models/itemModel");
const { warehouseModel } = require("./src/modules/warehouse/models/warehouseModel");

async function warehouseLabels(visibleItems, visibleWarehouses) {
  const pairs = await joinRelated({
    from: itemModel,
    via: "warehouse",
    to: warehouseModel,
    sources: visibleItems,
    targets: visibleWarehouses,
  });
  return pairs.map(({ source, target }) => ({
    itemId: source.itemId,
    title: target.title,
  }));
}
```

Pass at most 250 rows on each side with distinct public IDs and their positive versions. Project the reference on the source. The service performs one inner join on the declared foreign key, with bound ID sets and a check of both current versions and archive states. It preserves source order and returns the original approved pairs. An omitted reference, absent target, stale version or archived row produces no pair. Invalid models, an unchecked reference, malformed IDs or duplicate identities fail the operation. The helper uses the service SQL transaction guard and can serialize with writes. It adds no public route.
