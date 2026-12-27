<!-- kimepop:generated — do not edit. Derived from sale.spec.js. Re-run `kimepop generate` after changing it. -->

# Sale — API reference

Manages the lifecycle of sales in the system.

## Fields

| Field | Type | Required | Constraints | Notes |
|---|---|---|---|---|
| `amount` | number | yes | — |  |
| `invoice` | string | no | — |  |

Every record additionally carries the framework's base fields (§7.4):
`saleId`, `isArchived`, `archivedAt`, `archivedBy`, `archiveReason`,
`createdAt`, `createdBy`, `lastModifiedAt`, `lastModifiedBy`, `version`, `metadata`.

## Status lifecycle

This entity has no workflow status. It tracks `isArchived` only (archive ⇄ restore).

## Routes

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/v1/sales` | `sale:read` | List sales (paginated, archived excluded) |
| GET | `/api/v1/sales/{saleId}` | `sale:read` | Get one sale |
| POST | `/api/v1/sales` | `sale:create` | Create a sale |
| POST | `/api/v1/sales/bulk` | `sale:create` | Create up to 100 sales |
| PATCH | `/api/v1/sales/{saleId}` | `sale:update` | Update a sale |
| PATCH | `/api/v1/sales/bulk` | `sale:update` | Update many sales |
| PATCH | `/api/v1/sales/{saleId}/archive` | `sale:archive` | Archive (reason required) |
| PATCH | `/api/v1/sales/bulk/archive` | `sale:archive` | Archive many |
| PATCH | `/api/v1/sales/{saleId}/restore` | `sale:restore` | Restore an archived record |
| PATCH | `/api/v1/sales/bulk/restore` | `sale:restore` | Restore many |
| DELETE | `/api/v1/sales/{saleId}` | `sale:delete` | Permanent delete — restricted (§15.5) |
| DELETE | `/api/v1/sales/bulk` | `sale:delete` | Permanent bulk delete — restricted |

Filters on `GET /api/v1/sales`: `invoice`.
Sortable by: `createdAt`, `lastModifiedAt`, `amount`, `invoice`.

All routes require authentication. Permissions are checked by `authorize()`
before the controller runs (§11.2).

## Permissions

- `sale:read`
- `sale:create`
- `sale:update`
- `sale:archive`
- `sale:restore`
- `sale:delete`

## Events published

- `BILLING_SALE_CREATED`
- `BILLING_SALE_BULK_CREATED`
- `BILLING_SALE_UPDATED`
- `BILLING_SALE_BULK_UPDATED`
- `BILLING_SALE_ARCHIVED`
- `BILLING_SALE_BULK_ARCHIVED`
- `BILLING_SALE_RESTORED`
- `BILLING_SALE_BULK_RESTORED`
- `BILLING_SALE_DELETED`
- `BILLING_SALE_BULK_DELETED`

Every payload follows the §12.2 envelope: `eventId`, `eventName`, `actor`,
`entity`, `previous`, `changes`, `reason`, `metadata`, `correlationId`,
`occurredAt`.

## Response shapes

Success (§17.1) — `{ success, message, data, meta? }`.
Failure (§17.2) — `{ success: false, message, error: { code, details } }`.
Lists carry `meta: { page, limit, total, pages, hasNext, hasPrev }` (§17.3).
