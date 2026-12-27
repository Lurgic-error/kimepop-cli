# Validate saved modules and export their relationships

Open a saved Go or Node.js service in the local project builder. In a workspace, open the member service first. Choose **Project tools → Validate & export graph**.

The drawer checks the saved service, displays its revision and counts public modules and references. You can continue editing an unsaved draft. Only declarations on disk count toward this check. It reads no application records and does not run project code, compile a server or apply migrations.

Choose **Download DOT** to save `modules.dot` for Graphviz. For a long graph, the drawer shows the first 60 lines and the file contains every permitted line. The builder checks the selected service and source revision again when you download. If files changed, save your draft, reopen the service and check the new revision before exporting.

## Reading the result

- The builder uses the same declaration checks as `validate --json` and the same relationship list as `graph`. The public subset uses the `graph --dot` format. Node.js can report several targets of a polymorphic reference. Go reports fields with a single `to` target. The export does not infer additional edges.
- The public graph omits IAM, scoped or protected modules, hidden fields and references to excluded targets. It withholds all alternatives if one reported target of a field is protected. Missing links in a public export cannot establish that a resource has no dependents.
- A service without public modules gets an empty state. A service with public modules and zero eligible links can export its module names.
- A successful check concerns the module declarations and their references. It provides no guarantee about live database structure, stored records, deployment readiness or runtime grants.

## Boundaries

This tool is available for a selected local development source service. It excludes deployment views and workspace-wide exports. The builder accepts static Node.js declarations and checks Go declarations in a private temporary directory using the trusted Go launcher. Dynamic source, unsupported spec paths and linked files cannot be exported through this tool.

The supported size is up to 512 modules, 32,768 reported relationships and 2 MiB of public DOT. The static readers also apply their own size limits, including 8 MiB for Go and 16 MiB for Node.js source inputs. For a larger or custom service, inspect the declarations locally using the CLI. Its raw output can include private names and should be reviewed before sharing.
