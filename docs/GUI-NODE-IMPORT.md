# Import Node.js modules into Go

Use **Project tools → Import Node.js modules** to review a one-time copy of public module definitions. The Node.js project stays where it is. The Go project keeps its own database, authorization and deployment settings.

1. Run `kimepop gui` on the computer holding both projects. Choose **Open project** and select a trusted standalone Go service. A newly generated Go project with no modules works. Save or undo any draft changes first.
2. Choose **Project tools → Import Node.js modules → Choose Node.js folder**. Select the root of one standalone Node.js project. The browser never submits a folder path.
3. Check the source package, destination service, module names, changed files and offline operations. Cancel to leave both folders unchanged. To try the result separately, select **Publish a separate copy**, then **Publish copy** and choose a private folder outside both projects.
4. For an in-place save, choose **Apply changes**. Review **Source history** and retain the backup under `.kimepop/.gui-backups`. If a response is lost, use **Check status** in the same session before taking another action.
5. Inspect the generated Go authorization rules, add or review any business policies, run tests and review **Schema migration** separately. No database records, account grants, credentials or stored file data move with the declarations.

## Supported definitions

The desktop chooser accepts one generated Node.js 3.x project from version 3.1.0 onward with an intact ownership record, default actor configuration and static `module.exports` JSON specs. It reads up to 32 modules, 128 fields per module, 256 KiB per inspected file, 8 MiB of checked declarations and code, and 4,096 module tree entries. Keep module and field identifiers public. Descriptions and example values are omitted.

The import accepts top-level modules and their direct children with default routes, standard actions, explicit status transitions, simple scalar or array fields and ordinary references within that source. The Go importer turns an implicit required child parent ID into a parent reference. The host compares the generated Go definitions against the reviewed fields, actions and status settings. A name clash fails the review. No existing module gets replaced.

Only use the desktop chooser on standalone services. A terminal-pinned session, workspace membership, an installed project map, enterprise deployment or IAM requires a separate migration plan. Source specifications with custom logic, protected fields, managed numbering, special relationships, IAM or extension settings require manual review. The GUI declines unsupported declarations as a group. Generated file hashes help detect changed hooks and policies. They do not certify third-party code. Kimepop never evaluates the selected Node.js source.

## Review and recovery

The GUI stages a fresh tree of accepted declarations for `kimepop-go import-node`. It then checks the generated project with `doctor` and applies the existing file ownership controls. Both the selected source declarations and the saved Go revision must still match before publication. Reopen and review after any conflict.

To discard a separate copy, retain the originals and remove only the published copy after confirming its location. For in-place recovery, stop writes and compare the saved source against the backup and its `added.json` list. Restore the previous files and remove only unchanged additions belonging to that import. If a database migration was applied later, review its own backup and recovery plan separately. The broader [command-line import guide](GO.md) covers projects requiring explicit actor, IAM, legacy or data migration decisions.
