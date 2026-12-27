/**
 * Module spec — the single source of truth for the Invoice domain.
 *
 * Everything under _generated/ is derived from this file. Edit the spec,
 * then run:
 *
 *   kimepop generate invoice
 *
 * Authored files (use cases, policies, handlers, custom entity rules) are
 * never overwritten by that command.
 *
 * The transitions table below starts permissive. Narrow it to the moves the
 * business actually allows — the entity refuses everything else (§6.4).
 */
module.exports = {
  "name": "invoice",
  "domain": "billing",
  "basePath": "invoices",
  "description": "Manages the lifecycle of invoices in the system.",
  "fields": {
    "number": {
      "type": "string",
      "required": true,
      "example": "Example number"
    },
    "total": {
      "type": "number",
      "required": true,
      "example": 1
    },
    "issuedOn": {
      "type": "date",
      "example": "2026-04-27T00:00:00.000Z"
    },
    "cancelReason": {
      "type": "string",
      "example": "Example cancelReason"
    }
  },
  "statuses": [
    "draft",
    "issued",
    "paid",
    "cancelled",
    "archived"
  ],
  "initialStatus": "draft",
  "transitions": {
    "draft": [
      "issued",
      "paid",
      "cancelled",
      "archived"
    ],
    "issued": [
      "draft",
      "paid",
      "cancelled",
      "archived"
    ],
    "paid": [
      "draft",
      "issued",
      "cancelled",
      "archived"
    ],
    "cancelled": [
      "draft",
      "issued",
      "paid",
      "archived"
    ],
    "archived": [
      "draft",
      "issued",
      "paid",
      "cancelled"
    ]
  },
  "actions": [
    "find",
    "list",
    "create",
    "update",
    "archive",
    "restore",
    "delete",
    "changeStatus"
  ]
};
