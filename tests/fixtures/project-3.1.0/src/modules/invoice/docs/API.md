<!-- kimepop:generated — do not edit. Derived from invoice.spec.js. Re-run `kimepop generate` after changing it. -->

# Invoice — API reference

Manages the lifecycle of invoices in the system.

## Fields

| Field | Type | Required | Constraints | Notes |
|---|---|---|---|---|
| `number` | string | yes | — |  |
| `total` | number | yes | — |  |
| `issuedOn` | date | no | — |  |
| `cancelReason` | string | no | — |  |

Every record additionally carries the framework's base fields (§7.4):
`invoiceId`, `isArchived`, `archivedAt`, `archivedBy`, `archiveReason`,
`createdAt`, `createdBy`, `lastModifiedAt`, `lastModifiedBy`, `version`, `metadata`, `status`.

## Status lifecycle

Statuses: `draft`, `issued`, `paid`, `cancelled`, `archived`. Initial: `draft`.


## Routes

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/v1/invoices` | `invoice:read` | List invoices (paginated, archived excluded) |
| GET | `/api/v1/invoices/{invoiceId}` | `invoice:read` | Get one invoice |
| POST | `/api/v1/invoices` | `invoice:create` | Create an invoice |
| POST | `/api/v1/invoices/bulk` | `invoice:create` | Create up to 100 invoices |
| PATCH | `/api/v1/invoices/{invoiceId}` | `invoice:update` | Update an invoice |
| PATCH | `/api/v1/invoices/bulk` | `invoice:update` | Update many invoices |
| PATCH | `/api/v1/invoices/{invoiceId}/archive` | `invoice:archive` | Archive (reason required) |
| PATCH | `/api/v1/invoices/bulk/archive` | `invoice:archive` | Archive many |
| PATCH | `/api/v1/invoices/{invoiceId}/restore` | `invoice:restore` | Restore an archived record |
| PATCH | `/api/v1/invoices/bulk/restore` | `invoice:restore` | Restore many |
| PATCH | `/api/v1/invoices/{invoiceId}/status` | `invoice:changeStatus` | Change status (transition rules enforced) |
| DELETE | `/api/v1/invoices/{invoiceId}` | `invoice:delete` | Permanent delete — restricted (§15.5) |
| DELETE | `/api/v1/invoices/bulk` | `invoice:delete` | Permanent bulk delete — restricted |

Filters on `GET /api/v1/invoices`: `number`, `cancelReason`, `status`.
Sortable by: `createdAt`, `lastModifiedAt`, `number`, `total`, `issuedOn`, `cancelReason`.

All routes require authentication. Permissions are checked by `authorize()`
before the controller runs (§11.2).

## Permissions

- `invoice:read`
- `invoice:create`
- `invoice:update`
- `invoice:archive`
- `invoice:restore`
- `invoice:delete`
- `invoice:changeStatus`

## Events published

- `BILLING_INVOICE_CREATED`
- `BILLING_INVOICE_BULK_CREATED`
- `BILLING_INVOICE_UPDATED`
- `BILLING_INVOICE_BULK_UPDATED`
- `BILLING_INVOICE_ARCHIVED`
- `BILLING_INVOICE_BULK_ARCHIVED`
- `BILLING_INVOICE_RESTORED`
- `BILLING_INVOICE_BULK_RESTORED`
- `BILLING_INVOICE_STATUS_CHANGED`
- `BILLING_INVOICE_DELETED`
- `BILLING_INVOICE_BULK_DELETED`

Every payload follows the §12.2 envelope: `eventId`, `eventName`, `actor`,
`entity`, `previous`, `changes`, `reason`, `metadata`, `correlationId`,
`occurredAt`.

## Response shapes

Success (§17.1) — `{ success, message, data, meta? }`.
Failure (§17.2) — `{ success: false, message, error: { code, details } }`.
Lists carry `meta: { page, limit, total, pages, hasNext, hasPrev }` (§17.3).
