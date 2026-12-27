/**
 * Module spec — people and service accounts that can sign in.
 *
 * Installed by `kimepop add-iam`. This is an ordinary module spec: edit it
 * and run `kimepop generate users` like any other.
 *
 * Fields marked `internal` are owned by the server — a client can never set
 * them through a request. `password` is marked `inputOnly` instead: it is
 * accepted and validated on create (required, at least MIN_PASSWORD_LENGTH
 * characters), but nothing persists it — createUser.js hashes it into
 * `passwordHash` and the plaintext never reaches the entity, the model, a
 * response or an event payload. `internal` and `inputOnly` are opposites
 * (server-owned-and-stored vs. client-supplied-and-never-stored), which is
 * why `passwordHash` and `password` are two separate fields rather than one
 * field wearing both flags.
 *
 * `password`'s minLength (12) must equal MIN_PASSWORD_LENGTH in
 * templates/core/iam/passwords.js. This file cannot import that module — a
 * module spec is loaded both from the preset directory (by `add-iam`) and
 * from inside a generated project (by `kimepop generate`), and no relative
 * path resolves in both places — so the value is a literal here, and
 * tests/iamPasswords.test.js asserts the two stay equal so they cannot
 * drift apart silently.
 *
 * `password` also declares `trim: false`. The generic string coercion in
 * generators/validators.js trims by default (§7's schema-level trimming
 * expects the same), which is right for a name or an email and wrong for a
 * password: `hashPassword`/`verifyPassword` (templates/core/iam/passwords.js)
 * canonicalise with NFKC only and never trim, so a password created with
 * surrounding whitespace must be verified with that same whitespace intact.
 * Trimming it on create but not on login silently locks the account out —
 * the password the user chose can never authenticate again.
 */
module.exports = {
  name: "user",
  domain: "iam",
  basePath: "users",
  description: "People and service accounts that can sign in.",
  fields: {
    email: {
      type: "email",
      required: true,
      unique: true,
      index: true,
      // Normalised at the schema level, not just by createUser/
      // findForAuthentication, so every write path agrees — including the
      // generic updateUser, and any direct model write that skips the
      // request validator entirely. Without this, editing an email with
      // different casing locks the account out of sign-in (the auth flow
      // always looks up lowercase) and the unique index, being
      // case-sensitive, lets two accounts differing only in case coexist.
      lowercase: true,
      trim: true,
      example: "grace@example.org",
    },
    fullName: { type: "string", required: true, example: "Grace Mushi" },
    // See the module comment above — minLength must equal MIN_PASSWORD_LENGTH
    // and trim: false must stay, or a password with surrounding whitespace
    // can never be used to log in again.
    password: {
      type: "string",
      inputOnly: true,
      required: true,
      minLength: 12,
      trim: false,
    },
    passwordHash: { type: "string", internal: true },
    roles: { type: "string", array: true, index: true },
    directPermissions: { type: "string", array: true },
    mustChangePassword: { type: "boolean", default: false },
    lastLoginAt: { type: "date", internal: true },
    failedLoginAttempts: { type: "integer", default: 0, internal: true },
    lockedUntil: { type: "date", internal: true },
  },
  statuses: ["active", "suspended", "archived"],
  initialStatus: "active",
  transitions: {
    active: ["suspended", "archived"],
    suspended: ["active", "archived"],
    archived: ["active"],
  },
  // §15.5 — a user is archived, never hard-deleted: audit records reference them.
  // changeStatus is what lets an administrator suspend/reinstate a user
  // (active <-> suspended) now that the generic PATCH refuses `status`
  // outright; archived still only moves through the archive/restore actions
  // (validateChangeUserStatus refuses "archived" for that reason).
  actions: ["find", "list", "create", "update", "archive", "restore", "changeStatus"],
  bulk: false,
};
