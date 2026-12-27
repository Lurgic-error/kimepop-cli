# Name records and collections

In the schema designer, choose **Add module** and expand **Customize names**. The same choices appear in the guided module form. Choose a parent first when creating a child. The form previews the record ID, default read permission and collection path. The CLI preview shows the flags for the selected runtime.

| Choice | Effect |
| --- | --- |
| Module name | Identifies the module folder and its owner. |
| Singular name | Sets the generated entity, record ID prefix, default grant prefix and the implicit parent reference on children. |
| Plural name | Sets the collection name and its default route. An explicit endpoint path or permission continues to take priority. |

For example, keep the `crmFeedback` folder, set the singular name to `customerNote` and use `replies` for the collection. Add the child `equipment` with the singular name `device`. Both runtimes generate the same public names.

| Module | ID | Default read permission | Collection |
| --- | --- | --- | --- |
| crmFeedback | customerNoteId | customerNote:read | /api/v1/replies |
| crmFeedback/equipment | deviceId | device:read | /api/v1/replies/devices |

Send the parent ID in the child's `customerNote` field. A service connection must map this required ID as an unchanged string. The receiving service still checks its access rules.

In a fresh project use the pair of commands for your runtime.

```sh
kimepop-go add-module crmFeedback --singular customerNote --plural replies --fields 'subject:string!'
kimepop-go add-sub-module crmFeedback equipment --singular device --fields 'subject:string!'
```

```sh
kimepop add-module crmFeedback --singular customerNote --plural replies --fields 'subject:string!'
kimepop add-sub-module crmFeedback equipment --singular device --fields 'subject:string!'
```

## Before generation

- Blank names keep the existing defaults. With both boxes blank, an ambiguous name such as `crmFeedback` receives `crmFeedbackEntries` as its plural. When an explicit singular has no distinct plural, supply one.
- Begin with a letter and use letters and digits only. The designer accepts at most 63 characters for a singular and 70 for a plural. Choose a public singular name that can be shown in a workspace. Reserved names, credential names and protected IAM aliases are unavailable.
- Use distinct generated identities within a service and across consumers of a shared IAM issuer. Use different collection paths for modules at the same level.
- Check role grants and incoming links before changing a draft name. Correct stale links before generating. A new grant name does not grant a role access on its own.

## Existing services

Use **Review changes** to inspect the new parent and child definitions and generated files. Applying the review creates the files and follows the usual source backup process. Once a module exists on disk, the designer keeps its authored identity locked. An unrelated field edit preserves its declaration. Reopen the project to verify the saved route. A name change to an installed module requires a separate, reviewed source and data migration.

If the generated identifier differs from the requested name, upgrade the builder and its local CLI together, reopen the saved design and generate a fresh preview. No mismatched archive is returned when the expected definition is missing.
