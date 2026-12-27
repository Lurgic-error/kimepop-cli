<!-- kimepop:generated — do not edit. Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. -->

# Milestone — API reference

Manages the lifecycle of milestones in the system.

## Fields

| Field | Type | Required | Constraints | Notes |
|---|---|---|---|---|
| `project` | string | yes | parent reference |  |
| `title` | string | yes | — |  |

Every record additionally carries the framework's base fields (§7.4):
`milestoneId`, `isArchived`, `archivedAt`, `archivedBy`, `archiveReason`,
`createdAt`, `createdBy`, `lastModifiedAt`, `lastModifiedBy`, `version`, `metadata`.

## Status lifecycle

This entity has no workflow status. It tracks `isArchived` only (archive ⇄ restore).

## Routes

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/v1/projects/milestones` | `milestone:read` | List milestones (paginated, archived excluded) |
| GET | `/api/v1/projects/milestones/{milestoneId}` | `milestone:read` | Get one milestone |
| POST | `/api/v1/projects/milestones` | `milestone:create` | Create a milestone |
| POST | `/api/v1/projects/milestones/bulk` | `milestone:create` | Create up to 100 milestones |
| PATCH | `/api/v1/projects/milestones/{milestoneId}` | `milestone:update` | Update a milestone |
| PATCH | `/api/v1/projects/milestones/bulk` | `milestone:update` | Update many milestones |
| PATCH | `/api/v1/projects/milestones/{milestoneId}/archive` | `milestone:archive` | Archive (reason required) |
| PATCH | `/api/v1/projects/milestones/bulk/archive` | `milestone:archive` | Archive many |
| PATCH | `/api/v1/projects/milestones/{milestoneId}/restore` | `milestone:restore` | Restore an archived record |
| PATCH | `/api/v1/projects/milestones/bulk/restore` | `milestone:restore` | Restore many |
| DELETE | `/api/v1/projects/milestones/{milestoneId}` | `milestone:delete` | Permanent delete — restricted (§15.5) |
| DELETE | `/api/v1/projects/milestones/bulk` | `milestone:delete` | Permanent bulk delete — restricted |

Filters on `GET /api/v1/projects/milestones`: `project`, `title`.
Sortable by: `createdAt`, `lastModifiedAt`, `project`, `title`.

All routes require authentication. Permissions are checked by `authorize()`
before the controller runs (§11.2).

## Permissions

- `milestone:read`
- `milestone:create`
- `milestone:update`
- `milestone:archive`
- `milestone:restore`
- `milestone:delete`

## Events published

- `DELIVERY_MILESTONE_CREATED`
- `DELIVERY_MILESTONE_BULK_CREATED`
- `DELIVERY_MILESTONE_UPDATED`
- `DELIVERY_MILESTONE_BULK_UPDATED`
- `DELIVERY_MILESTONE_ARCHIVED`
- `DELIVERY_MILESTONE_BULK_ARCHIVED`
- `DELIVERY_MILESTONE_RESTORED`
- `DELIVERY_MILESTONE_BULK_RESTORED`
- `DELIVERY_MILESTONE_DELETED`
- `DELIVERY_MILESTONE_BULK_DELETED`

Every payload follows the §12.2 envelope: `eventId`, `eventName`, `actor`,
`entity`, `previous`, `changes`, `reason`, `metadata`, `correlationId`,
`occurredAt`.

## Response shapes

Success (§17.1) — `{ success, message, data, meta? }`.
Failure (§17.2) — `{ success: false, message, error: { code, details } }`.
Lists carry `meta: { page, limit, total, pages, hasNext, hasPrev }` (§17.3).
