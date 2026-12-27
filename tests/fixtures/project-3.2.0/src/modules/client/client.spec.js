/**
 * Module spec — the single source of truth for the Client domain.
 *
 * Everything under _generated/ is derived from this file. Edit the spec,
 * then run:
 *
 *   kimepop generate client
 *
 * Authored files (use cases, policies, handlers, custom entity rules) are
 * never overwritten by that command.
 *
 * The transitions table below starts permissive. Narrow it to the moves the
 * business actually allows — the entity refuses everything else (§6.4).
 */
module.exports = {
  "name": "client",
  "domain": "crm",
  "basePath": "clients",
  "description": "Manages the lifecycle of clients in the system.",
  "fields": {
    "name": {
      "type": "string",
      "required": true,
      "example": "Example name"
    },
    "status2": {
      "type": "string",
      "example": "Example status2"
    }
  },
  "statuses": [
    "active",
    "inactive",
    "archived"
  ],
  "initialStatus": "active",
  "transitions": {
    "active": [
      "inactive",
      "archived"
    ],
    "inactive": [
      "active",
      "archived"
    ],
    "archived": [
      "active",
      "inactive"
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
