/**
 * Module spec — the single source of truth for the Milestone domain.
 *
 * Everything under _generated/ is derived from this file. Edit the spec,
 * then run:
 *
 *   kimepop generate project/milestone
 *
 * Authored files (use cases, policies, handlers, custom entity rules) are
 * never overwritten by that command.
 */
module.exports = {
  "name": "milestone",
  "domain": "delivery",
  "basePath": "milestones",
  "description": "Manages the lifecycle of milestones in the system.",
  "fields": {
    "project": {
      "type": "string",
      "required": true,
      "index": true,
      "parent": true,
      "example": "Example project"
    },
    "title": {
      "type": "string",
      "required": true,
      "example": "Example title"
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
