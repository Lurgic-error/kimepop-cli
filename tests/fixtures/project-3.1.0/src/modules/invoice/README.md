# Invoice Module

## Purpose

Manages the lifecycle of invoices in the system.

## Business Context

> _Document the business problem this module solves, the stakeholders, and any compliance drivers._

## Main Entities

- **Invoice** — aggregate root, identified by `invoiceId`.

## Value Objects

- **ActorSnapshot** — `createdBy`, `lastModifiedBy`, `archivedBy`.

## Business Rules

> _Rules that cannot be expressed as a field constraint go in the `validate`
> hook in `entities/invoice.js`. Document them here._

## Status Lifecycle

Statuses: `draft`, `issued`, `paid`, `cancelled`, `archived`. Initial: `draft`.


## Routes, Permissions and Events

See [`docs/API.md`](./docs/API.md) — generated from
`invoice.spec.js` and always current.

## Policies and Access Scope

> _Ownership and scope rules (§15.3) live in `policies/invoice.policy.js`._

## Events Handled

> _Subscriptions to other modules' events go in `handlers/`._

## Audit Logs Produced

Every lifecycle event writes an audit record via the audit middleware wired
in `handlers/invoiceHandlers.js` (§16.3).

## Dependencies

> _List other modules or external services this one calls._

## Testing Notes

- `tests/_generated/` is derived from the spec and re-written on every
  `kimepop generate`. Do not edit it.
- `tests/invoice.test.js` is yours — put domain rules,
  workflow scenarios and integration tests there.

## Known Constraints

> _Document anything a future maintainer would be surprised by._
