<!-- kimepop:generated — do not edit. Derived from client.spec.js. Re-run `kimepop generate` after changing it. -->

# Client — API reference

Manages the lifecycle of clients in the system.

## Fields

| Field | Type | Required | Constraints | Notes |
|---|---|---|---|---|
| `name` | string | yes | — |  |
| `status2` | string | no | — |  |

Every record additionally carries the framework's base fields (§7.4):
`clientId`, `isArchived`, `archivedAt`, `archivedBy`, `archiveReason`,
`createdAt`, `createdBy`, `lastModifiedAt`, `lastModifiedBy`, `version`, `metadata`, `status`.

## Status lifecycle

Statuses: `active`, `inactive`, `archived`. Initial: `active`.


## Routes

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/v1/clients` | `client:read` | List clients (paginated, archived excluded) |
| GET | `/api/v1/clients/{clientId}` | `client:read` | Get one client |
| POST | `/api/v1/clients` | `client:create` | Create a client |
| POST | `/api/v1/clients/bulk` | `client:create` | Create up to 100 clients |
| PATCH | `/api/v1/clients/{clientId}` | `client:update` | Update a client |
| PATCH | `/api/v1/clients/bulk` | `client:update` | Update many clients |
| PATCH | `/api/v1/clients/{clientId}/archive` | `client:archive` | Archive (reason required) |
| PATCH | `/api/v1/clients/bulk/archive` | `client:archive` | Archive many |
| PATCH | `/api/v1/clients/{clientId}/restore` | `client:restore` | Restore an archived record |
| PATCH | `/api/v1/clients/bulk/restore` | `client:restore` | Restore many |
| PATCH | `/api/v1/clients/{clientId}/status` | `client:changeStatus` | Change status (transition rules enforced) |
| DELETE | `/api/v1/clients/{clientId}` | `client:delete` | Permanent delete — restricted (§15.5) |
| DELETE | `/api/v1/clients/bulk` | `client:delete` | Permanent bulk delete — restricted |

Filters on `GET /api/v1/clients`: `name`, `status2`, `status`.
Sortable by: `createdAt`, `lastModifiedAt`, `name`, `status2`.

All routes require authentication. Permissions are checked by `authorize()`
before the controller runs (§11.2).

## Permissions

- `client:read`
- `client:create`
- `client:update`
- `client:archive`
- `client:restore`
- `client:delete`
- `client:changeStatus`

## Events published

- `CRM_CLIENT_CREATED`
- `CRM_CLIENT_BULK_CREATED`
- `CRM_CLIENT_UPDATED`
- `CRM_CLIENT_BULK_UPDATED`
- `CRM_CLIENT_ARCHIVED`
- `CRM_CLIENT_BULK_ARCHIVED`
- `CRM_CLIENT_RESTORED`
- `CRM_CLIENT_BULK_RESTORED`
- `CRM_CLIENT_STATUS_CHANGED`
- `CRM_CLIENT_DELETED`
- `CRM_CLIENT_BULK_DELETED`

Every payload follows the §12.2 envelope: `eventId`, `eventName`, `actor`,
`entity`, `previous`, `changes`, `reason`, `metadata`, `correlationId`,
`occurredAt`.

## Response shapes

Success (§17.1) — `{ success, message, data, meta? }`.
Failure (§17.2) — `{ success: false, message, error: { code, details } }`.
Lists carry `meta: { page, limit, total, pages, hasNext, hasPrev }` (§17.3).
