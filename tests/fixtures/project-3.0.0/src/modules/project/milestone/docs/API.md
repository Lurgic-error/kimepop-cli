<!-- kimepop:generated — do not edit. Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. -->

# Milestone — API reference

Manages the lifecycle of milestones in the system.

## Fields

| Field | Type | Required | Constraints | Notes |
|---|---|---|---|---|
| `title` | string | yes | — |  |
| `amount` | number | no | — |  |

Every record additionally carries the framework's base fields (§7.4):
`milestoneId`, `isArchived`, `archivedAt`, `archivedBy`, `archiveReason`,
`createdAt`, `createdBy`, `lastModifiedAt`, `lastModifiedBy`, `version`, `metadata`, `status`.

## Status lifecycle

Statuses: `planned`, `done`, `archived`. Initial: `planned`.


## Routes

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/v1/milestone` | `milestone:read` | List milestones (paginated, archived excluded) |
| GET | `/api/v1/milestone/{milestoneId}` | `milestone:read` | Get one milestone |
| POST | `/api/v1/milestone` | `milestone:create` | Create a milestone |
| POST | `/api/v1/milestone/bulk` | `milestone:create` | Create up to 100 milestones |
| PATCH | `/api/v1/milestone/{milestoneId}` | `milestone:update` | Update a milestone |
| PATCH | `/api/v1/milestone/bulk` | `milestone:update` | Update many milestones |
| PATCH | `/api/v1/milestone/{milestoneId}/archive` | `milestone:archive` | Archive (reason required) |
| PATCH | `/api/v1/milestone/bulk/archive` | `milestone:archive` | Archive many |
| PATCH | `/api/v1/milestone/{milestoneId}/restore` | `milestone:restore` | Restore an archived record |
| PATCH | `/api/v1/milestone/bulk/restore` | `milestone:restore` | Restore many |
| DELETE | `/api/v1/milestone/{milestoneId}` | `milestone:delete` | Permanent delete — restricted (§15.5) |
| DELETE | `/api/v1/milestone/bulk` | `milestone:delete` | Permanent bulk delete — restricted |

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
