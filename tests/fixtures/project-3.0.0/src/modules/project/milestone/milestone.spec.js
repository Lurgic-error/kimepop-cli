/**
 * Module spec — the single source of truth for the Milestone domain.
 *
 * Everything under _generated/ is derived from this file. Edit the spec,
 * then run:
 *
 *   kimepop generate milestones
 *
 * Authored files (use cases, policies, handlers, custom entity rules) are
 * never overwritten by that command.
 *
 * The transitions table below starts permissive. Narrow it to the moves the
 * business actually allows — the entity refuses everything else (§6.4).
 */
module.exports = {
  "name": "milestone",
  "domain": "delivery",
  "basePath": "milestone",
  "description": "Manages the lifecycle of milestones in the system.",
  "fields": {
    "title": {
      "type": "string",
      "required": true,
      "example": "Example title"
    },
    "amount": {
      "type": "number",
      "example": 1
    }
  },
  "statuses": [
    "planned",
    "done",
    "archived"
  ],
  "initialStatus": "planned",
  "transitions": {
    "planned": [
      "done",
      "archived"
    ],
    "done": [
      "planned",
      "archived"
    ],
    "archived": [
      "planned",
      "done"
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
