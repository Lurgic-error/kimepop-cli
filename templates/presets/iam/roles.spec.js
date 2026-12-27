/**
 * Module spec — named bundles of permissions.
 *
 * A role's `permissions` must all exist in the project's permission
 * registry; `kimepop doctor` enforces that.
 */
module.exports = {
  name: "role",
  domain: "iam",
  basePath: "roles",
  description: "Named bundles of permissions granted to users.",
  fields: {
    name: {
      type: "string",
      required: true,
      unique: true,
      index: true,
      example: "administrator",
    },
    description: { type: "string", example: "Full access to every module." },
    permissions: { type: "string", array: true, example: ["asset:read"] },
    // Set by `kimepop seed-iam`; a system role cannot be deleted.
    isSystem: { type: "boolean", default: false, internal: true },
  },
  actions: ["find", "list", "create", "update", "archive", "restore", "delete"],
  bulk: false,
};
