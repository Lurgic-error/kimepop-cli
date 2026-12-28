# Kimepop changelog

## 28 December 2026 · Node.js 3.4.6 and Go 0.5.0-rc.7

The [Node.js 3.4.6 and Go 0.5.0-rc.7 downloads](https://github.com/Lurgic-error/kimepop-cli/releases/tag/v0.5.0-rc.7) are unsigned. Compare the SHA-256 digest of your download with its entry in `SHA256SUMS` before installing. This checks file integrity and does not authenticate the publisher.

The commands have independent version numbers and work together in the local project builder.

- Updated file handling and offline workflows, workspace layouts, API documentation, generated administration and support history checks.
- Updated responsive controls in the project builder, query editor, generated workspaces, administration clients and Go portal. Narrow layouts use labelled dropdowns.
- Added [query mutations](docs/QUERY-MUTATIONS.md), report relationships, responsive [query scope selection](docs/QUERY-SCOPE.md), support history checks and local application failover rehearsals.
- This preview adds SQL reports, relational expansion, administration attachments and batch actions, locale catalogues, signed marketplace packages, independent Go handbook search and local deployment rehearsal. See [task walkthroughs](docs/DEVELOPER-TASKS.md).
- Added relational queries and native joins, generated administration, local handbook and signed extension search, Node.js cache and worker changes, and service qualification checks. See the [runtime guide](docs/RUNTIME-ROADMAP.md).
- The local builder includes [register workspaces](docs/REGISTER-WORKSPACES.md) and [managed workflows](docs/MANAGED-WORKFLOWS.md). See the [CLI guide](docs/CLI-SURFACES.md) for available commands.
- Node.js generates Express services with MongoDB, PostgreSQL, MySQL or SQLite. This line includes transaction and array validation changes since 3.3.2. Review [upgrade notes](docs/UPGRADING.md) before regenerating a project.
- Go generates standalone services with PostgreSQL as the default and SQLite for a local start. The Go command includes an offline designer. Review [database and migration options](docs/GO.md) and [compatibility differences](docs/GO-PARITY.md).
- The [local project builder](docs/GUI.md) supports shared designs and multi-service workspaces. Install the matching Node.js package for full console access and editing existing projects.

Back up both source and data before upgrading. Preview changes, preserve authored files, verify access rules and run generated tests before switching versions. Restoring an earlier CLI does not reverse schema changes.
