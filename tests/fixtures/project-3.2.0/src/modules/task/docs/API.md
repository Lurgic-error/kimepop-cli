<!-- kimepop:generated — do not edit. Derived from task.spec.js. Re-run `kimepop generate` after changing it. -->

# Task — API reference

Manages the lifecycle of tasks in the system.

## Fields

| Field | Type | Required | Constraints | Notes |
|---|---|---|---|---|
| `title` | string | yes | — |  |
| `project` | string | yes | — |  |
| `milestone` | string | no | — |  |

Every record additionally carries the framework's base fields (§7.4):
`taskId`, `isArchived`, `archivedAt`, `archivedBy`, `archiveReason`,
`createdAt`, `createdBy`, `lastModifiedAt`, `lastModifiedBy`, `version`, `metadata`.

## Status lifecycle

This entity has no workflow status. It tracks `isArchived` only (archive ⇄ restore).

## Routes

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/v1/tasks` | `task:read` | List tasks (paginated, archived excluded) |
| GET | `/api/v1/tasks/{taskId}` | `task:read` | Get one task |
| POST | `/api/v1/tasks` | `task:create` | Create a task |
| POST | `/api/v1/tasks/bulk` | `task:create` | Create up to 100 tasks |
| PATCH | `/api/v1/tasks/{taskId}` | `task:update` | Update a task |
| PATCH | `/api/v1/tasks/bulk` | `task:update` | Update many tasks |
| PATCH | `/api/v1/tasks/{taskId}/archive` | `task:archive` | Archive (reason required) |
| PATCH | `/api/v1/tasks/bulk/archive` | `task:archive` | Archive many |
| PATCH | `/api/v1/tasks/{taskId}/restore` | `task:restore` | Restore an archived record |
| PATCH | `/api/v1/tasks/bulk/restore` | `task:restore` | Restore many |
| DELETE | `/api/v1/tasks/{taskId}` | `task:delete` | Permanent delete — restricted (§15.5) |
| DELETE | `/api/v1/tasks/bulk` | `task:delete` | Permanent bulk delete — restricted |

Filters on `GET /api/v1/tasks`: `title`, `project`, `milestone`.
Sortable by: `createdAt`, `lastModifiedAt`, `title`, `project`, `milestone`.

All routes require authentication. Permissions are checked by `authorize()`
before the controller runs (§11.2).

## Permissions

- `task:read`
- `task:create`
- `task:update`
- `task:archive`
- `task:restore`
- `task:delete`

## Events published

- `DELIVERY_TASK_CREATED`
- `DELIVERY_TASK_BULK_CREATED`
- `DELIVERY_TASK_UPDATED`
- `DELIVERY_TASK_BULK_UPDATED`
- `DELIVERY_TASK_ARCHIVED`
- `DELIVERY_TASK_BULK_ARCHIVED`
- `DELIVERY_TASK_RESTORED`
- `DELIVERY_TASK_BULK_RESTORED`
- `DELIVERY_TASK_DELETED`
- `DELIVERY_TASK_BULK_DELETED`

Every payload follows the §12.2 envelope: `eventId`, `eventName`, `actor`,
`entity`, `previous`, `changes`, `reason`, `metadata`, `correlationId`,
`occurredAt`.

## Response shapes

Success (§17.1) — `{ success, message, data, meta? }`.
Failure (§17.2) — `{ success: false, message, error: { code, details } }`.
Lists carry `meta: { page, limit, total, pages, hasNext, hasPrev }` (§17.3).
