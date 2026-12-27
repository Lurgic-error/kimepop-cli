# Regenerate one saved module

Open the project folder in the desktop builder. In a service workspace, open the service first. Choose **Modules → the module → Details → Regenerate module**. This action uses the declarations saved to disk. Apply or undo unsaved edits first. The normal **Review changes** action still handles your working design.

1. Check the module name, included submodules and source revision. Kimepop stages the native `generate MODULE` command in a private directory. It does not pass `--force`.
2. Review each path and whether the file will be added or updated. Go can refresh the shared API reference, embedded OpenAPI document and service handbook. Edits in generated files can be replaced. Keep your custom code in authored files.
3. Cancel to leave the project unchanged or choose **Apply changes**. If the host offers **Publish a separate copy**, select it to review the result in another private folder. Neither operation applies database migrations.
4. After a lost response, choose **Check status** in the same session. Check **Project tools → Source history** for the receipt. Resolve an unconfirmed save before attempting another change.

## Scope and recovery

The desktop host accepts one exact business module from the selected service. It uses the same project revision, runtime checks and backup process as whole-project review. Children use their full names, such as `product/note`. Tenant deployments, enterprise profiles, managed IAM modules, ambiguous identities, executable Node configuration and Go imports or overrides are outside this action.

The native Go command may also render other modules. The Node.js command can refresh reverse references and shared files. If a change would cross the allowed scope, delete files or rewrite authored work, the host refuses the entire operation. Inspect the reason, save any outstanding work and use **Project tools → Regenerate modules** for a fresh full review when needed. Keep dynamic declarations in your trusted CLI workflow.

For an in-place save, **Backups and recovery** lists the exact `.kimepop/.gui-backups/<receipt>/` directory. An interrupted publication attempts to roll back already written files, preserving competing local edits. Stop writes, compare the receipt and verify backup contents before restoring any files. The backup preserves replaced files under their original relative paths and lists additions in `added.json`. Review later changes before removing any additions. Keep restored generated code, declarations, permissions and database migrations consistent. A generated-output-only save does not qualify for the automatic declaration undo.
