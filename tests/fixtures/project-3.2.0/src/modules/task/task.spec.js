/**
 * Module spec — the single source of truth for the Task domain.
 *
 * Everything under _generated/ is derived from this file. Edit the spec,
 * then run:
 *
 *   kimepop generate task
 *
 * Authored files (use cases, policies, handlers, custom entity rules) are
 * never overwritten by that command.
 */
module.exports = {
  "name": "task",
  "domain": "delivery",
  "basePath": "tasks",
  "description": "Manages the lifecycle of tasks in the system.",
  "fields": {
    "title": {
      "type": "string",
      "required": true,
      "example": "Example title"
    },
    "project": {
      "type": "string",
      "required": true,
      "example": "Example project"
    },
    "milestone": {
      "type": "string",
      "example": "Example milestone"
    }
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
