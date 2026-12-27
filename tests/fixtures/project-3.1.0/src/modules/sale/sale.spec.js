/**
 * Module spec — the single source of truth for the Sale domain.
 *
 * Everything under _generated/ is derived from this file. Edit the spec,
 * then run:
 *
 *   kimepop generate sale
 *
 * Authored files (use cases, policies, handlers, custom entity rules) are
 * never overwritten by that command.
 */
module.exports = {
  "name": "sale",
  "domain": "billing",
  "basePath": "sales",
  "description": "Manages the lifecycle of sales in the system.",
  "fields": {
    "amount": {
      "type": "number",
      "required": true,
      "example": 1
    },
    "invoice": {
      "type": "string",
      "example": "Example invoice"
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
