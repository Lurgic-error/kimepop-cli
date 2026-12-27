# Kimepop feature index

Use `kimepop handbook "relational"` to search the installed guides offline. Open the matching guide for commands, supported databases and limits.

| Task | Node.js | Go | Guide |
| --- | --- | --- | --- |
| Create a service | `kimepop new` | `kimepop-go new` | [Getting started](../README.md) |
| Choose relational storage and query records | Native tables and scoped queries | Native tables and scoped queries | [Storage, joins and queries](RUNTIME-ROADMAP.md) |
| Build a static administration client | `kimepop build-admin` | Use the companion Node.js CLI with the Go design | [Generated administration](GENERATED-ADMIN.md) |
| Explore extensions | `kimepop extension search` | `kimepop-go extension search` | [Command reference](CLI-SURFACES.md) |
| Compare generated services locally | SQLite | SQLite | [Service qualification](SERVICE-QUALIFICATION.md) |

## Working with existing data

For Node.js, review [relational storage and restore checks](NODE-RELATIONAL.md) before migrating a project. For Go, review [database options](GO.md) and [compatibility differences](GO-PARITY.md). Back up generated code and application data before an upgrade.

Use the [cache guide](NODE-CACHE.md) to scope cached data. The [project builder guide](GUI.md) covers both editions. Keep access checks in the service even when a field or action is hidden in the client.
