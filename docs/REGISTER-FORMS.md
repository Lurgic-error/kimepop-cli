# Business forms and approval workflows

[Import a register](REGISTER-WORKSPACES.md) · [Build the portal](REGISTER-PACKAGES.md) · [Wire owner commands](REGISTER-DELIVERY.md) · Acceptance results

For strict PostgreSQL workflow owners, Kimepop now generates React forms
from the same protected JSON contracts used by the typed client and Go
bindings. The host can keep the portal read-only by omitting `business`.
No project names, example values, usernames or role identifiers are needed
in the templates.

## Enable one workflow

1. Import or sync the reviewed workspace. Use `registerWorkflow` on the
   service and `registerPackages` on the workspace. Build the generated
   web folder outside the inventory. Keep host integrations in authored files.
2. Provide matching protected queue and detail operations to one audience.
   Map each operation with the Routes column `Workflow` or an unambiguous
   workflow prefix. Define the command using its permission in the table
   below. The editor expects a JSON object, an idempotency key and, after
   creation, one object path parameter and a version precondition.
   Required query parameters and a path on create need a custom editor.
3. Wire the reviewed command handlers in the owning service. Implement
   the list and read projections, grant resolver and transactional mutation.
   Validate every reference and recheck eligibility, assignments, tenant,
   office, purpose, evidence, holds and policy at the service. Return
   only data this actor may inspect. Include the current editable projection
   in `data`, permitted verbs in `allowed`, and permitted history in `history`.
   Expose revise only when the user may replace the complete editable body.
4. Mount the audience bundle on a secure origin. Supply workflow visibility
   and creation rights separately. Remount on scope or identity changes.

```js
const client = createClient({ origin: location.origin, token: currentAccessToken })
const close = mount(document.querySelector("#work"), {
  account: session.displayLabel,
  read: client.read,
  visible: session.readableWorkflows,
  business: {
    scope: session.opaqueRecoveryScope,
    create: session.creatableWorkflows,
    send: client.command,
    choices: (target, path) => directory.options(target, path),
    label: (workflow, path, language) => translations.label(workflow, path, language),
    validate: (target, body) => rules.fieldErrors(target, body),
    check: ({ operation, key }) => receipts.lookup(operation, key)
  }
})
```

The host supplies the session, catalogue, translations, rules and receipt
lookup in this example. Use the generated `Business` type in `Forms.tsx`.
A target carries workflow, record ID or null, action and current version.

| Permission | From | Result and authority |
| --- | --- | --- |
| create | New | Save a draft and bind its maker. |
| revise | Draft or returned | The maker saves a replacement draft. Prior review is cleared. |
| submit | Draft | The maker submits the current revision for review. |
| return | Submitted | A different human requests correction. The maker must revise before resubmitting. |
| assess | Submitted | An eligible reviewer other than the maker records one assessment. |
| record | Assessed submission | An authorized human records a permitted outcome. The maker cannot sign. A separate reviewer and signer are required when policy specifies this. |

Only supplied actions appear. The owner filters `allowed` for each record,
including whether assessment or signing is due. Each write requires review,
an explicit confirmation and a final action. The SDK validates the request
and never automatically retries a command. A saved draft is a service
write. Unsaved edits stay in the open view and are lost on confirmed reload.

## Field and decision rules

- Use `BodyPath` and `Widget` for business field hints. Nested objects,
  repeated rows, strings, booleans, numeric ranges, date and offset timestamps
  use the contract. Exact decimal strings retain their scale. Unknown fields,
  examples and defaults are excluded from the prepared body.
- Choices and labels use paths such as `fields.category`, `items[].unit` or
  `attachments[]`. Return an array of authorized `{value, label}` entries,
  an empty array for no choices and undefined for ordinary fields. Use
  approved labels including the document version, type and size for evidence.
  UUIDs and controlled lookups require host choices. The form links screened
  versions. File transfer, document authorization and signature verification
  remain owner responsibilities.
- Return named validation errors by indexed path, for example
  `items[0].quantity`, or an empty key for a form error. Revalidate in the
  service. The host supplies translated domain terms. English and Swahili
  control text is built in.
- In the versioned profile, `revisionId` and `contentHash` on submission or
  decision come from the current record. Return those fields in the applicable
  create, revise and submit receipts. Return the assessment's `id` in its
  receipt. The generated HTTP binding checks submitted references against
  the locked object's preceding receipts and checks outcome agreement before
  invoking the mutation. Bind any domain-specific references in the owner.
  Keep receipts available through the decision lifecycle.

## Recover an interrupted operation

Use a stable opaque scope unique to the app, tenant and principal. The
browser records only the command key and operation in session storage
before sending. A known rejection preserves the open form. On a conflict
review the latest record before reapplying any edits. An unknown result
blocks further writes in this portal session. A reload restores the attempt,
including after a reload during status lookup. The tab's storage is not a
durable server ledger. Resolve outstanding operations on the server across
devices and sessions.

The optional check callback must verify the initiating principal and scope
against the owner ledger. Return `received` only for a confirmed commit,
`rejected` only when non-commit is final, otherwise `pending` or `unavailable`.
An absent row alone cannot prove rejection. Receipt confirms a command,
not a particular approval outcome. Without a lookup, reconcile with the
owner before starting another attempt. Retain the prior client and service
artifacts for rollback. Disable editing by removing the business adapter,
reconcile outstanding receipts and preserve committed state and audits.
