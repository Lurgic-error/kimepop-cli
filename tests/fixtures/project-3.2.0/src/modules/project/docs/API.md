<!-- kimepop:generated — do not edit. Derived from project.spec.js. Re-run `kimepop generate` after changing it. -->

# Project — API reference

Manages the lifecycle of projects in the system.

## Fields

| Field | Type | Required | Constraints | Notes |
|---|---|---|---|---|
| `name` | string | yes | — |  |
| `client` | objectId | yes | ref: client |  |
| `clientName` | string | no | — |  |

Every record additionally carries the framework's base fields (§7.4):
`projectId`, `isArchived`, `archivedAt`, `archivedBy`, `archiveReason`,
`createdAt`, `createdBy`, `lastModifiedAt`, `lastModifiedBy`, `version`, `metadata`, `status`.

## Status lifecycle

Statuses: `draft`, `active`, `archived`. Initial: `draft`.


## Routes

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/v1/projects` | `project:read` | List projects (paginated, archived excluded) |
| GET | `/api/v1/projects/{projectId}` | `project:read` | Get one project |
| POST | `/api/v1/projects` | `project:create` | Create a project |
| POST | `/api/v1/projects/bulk` | `project:create` | Create up to 100 projects |
| PATCH | `/api/v1/projects/{projectId}` | `project:update` | Update a project |
| PATCH | `/api/v1/projects/bulk` | `project:update` | Update many projects |
| PATCH | `/api/v1/projects/{projectId}/archive` | `project:archive` | Archive (reason required) |
| PATCH | `/api/v1/projects/bulk/archive` | `project:archive` | Archive many |
| PATCH | `/api/v1/projects/{projectId}/restore` | `project:restore` | Restore an archived record |
| PATCH | `/api/v1/projects/bulk/restore` | `project:restore` | Restore many |
| PATCH | `/api/v1/projects/{projectId}/status` | `project:changeStatus` | Change status (transition rules enforced) |
| DELETE | `/api/v1/projects/{projectId}` | `project:delete` | Permanent delete — restricted (§15.5) |
| DELETE | `/api/v1/projects/bulk` | `project:delete` | Permanent bulk delete — restricted |

Filters on `GET /api/v1/projects`: `name`, `client`, `clientName`, `status`.
Sortable by: `createdAt`, `lastModifiedAt`, `name`, `client`, `clientName`.

All routes require authentication. Permissions are checked by `authorize()`
before the controller runs (§11.2).

## Permissions

- `project:read`
- `project:create`
- `project:update`
- `project:archive`
- `project:restore`
- `project:delete`
- `project:changeStatus`

## Events published

- `DELIVERY_PROJECT_CREATED`
- `DELIVERY_PROJECT_BULK_CREATED`
- `DELIVERY_PROJECT_UPDATED`
- `DELIVERY_PROJECT_BULK_UPDATED`
- `DELIVERY_PROJECT_ARCHIVED`
- `DELIVERY_PROJECT_BULK_ARCHIVED`
- `DELIVERY_PROJECT_RESTORED`
- `DELIVERY_PROJECT_BULK_RESTORED`
- `DELIVERY_PROJECT_STATUS_CHANGED`
- `DELIVERY_PROJECT_DELETED`
- `DELIVERY_PROJECT_BULK_DELETED`

Every payload follows the §12.2 envelope: `eventId`, `eventName`, `actor`,
`entity`, `previous`, `changes`, `reason`, `metadata`, `correlationId`,
`occurredAt`.

## Response shapes

Success (§17.1) — `{ success, message, data, meta? }`.
Failure (§17.2) — `{ success: false, message, error: { code, details } }`.
Lists carry `meta: { page, limit, total, pages, hasNext, hasPrev }` (§17.3).
