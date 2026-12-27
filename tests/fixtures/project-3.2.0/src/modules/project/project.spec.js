/**
 * Module spec — the single source of truth for the Project domain.
 *
 * Everything under _generated/ is derived from this file. Edit the spec,
 * then run:
 *
 *   kimepop generate project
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
    "client": {
      "type": "objectId",
      "required": true,
      "ref": "client",
      "example": "665f1c2e9a4b1c0012ab34cd"
    },
    "clientName": {
      "type": "string",
      "example": "Example clientName"
    }
  },
  "statuses": [
    "draft",
    "active",
    "archived"
  ],
  "initialStatus": "draft",
  "transitions": {
    "draft": [
      "active",
      "archived"
    ],
    "active": [
      "draft",
      "archived"
    ],
    "archived": [
      "draft",
      "active"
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
