/**
 * Module spec — the single source of truth for the Project domain.
 *
 * Everything under _generated/ is derived from this file. Edit the spec,
 * then run:
 *
 *   kimepop generate projects
 *
 * Authored files (use cases, policies, handlers, custom entity rules) are
 * never overwritten by that command.
 *
 * The transitions table below starts permissive. Narrow it to the moves the
 * business actually allows — the entity refuses everything else (§6.4).
 */
module.exports = {
  "name": "project",
  "domain": "delivery",
  "basePath": "projects",
  "description": "Manages the lifecycle of projects in the system.",
  "fields": {
    "name": {
      "type": "string",
      "required": true,
      "example": "Example name"
    },
    "currency": {
      "type": "enum",
      "required": true,
      "values": [
        "TZS",
        "USD"
      ],
      "example": "TZS"
    }
  },
  "statuses": [
    "draft",
    "active",
    "closed",
    "archived"
  ],
  "initialStatus": "draft",
  "transitions": {
    "draft": [
      "active",
      "closed",
      "archived"
    ],
    "active": [
      "draft",
      "closed",
      "archived"
    ],
    "closed": [
      "draft",
      "active",
      "archived"
    ],
    "archived": [
      "draft",
      "active",
      "closed"
    ]
  },
  "actions": [
    "find",
    "list",
    "create",
    "update",
    "archive",
    "restore",
    "delete"
  ]
};
