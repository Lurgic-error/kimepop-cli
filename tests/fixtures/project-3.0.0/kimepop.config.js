/**
 * Project-level declarations for project-3.0.0.
 *
 * Core assumes no business domain. Anything specific to yours — an employee
 * number, a directorate, a tenant id — is declared here and derived into the
 * actor snapshot's schema, its OpenAPI definition and its indexes.
 *
 * After changing this file run:
 *
 *   kimepop generate
 */
module.exports = {
  /**
   * Extra fields captured on every createdBy / lastModifiedBy / archivedBy.
   * Core always provides userId, fullName and email.
   *
   *   actor: {
   *     employeeId: { type: "string", index: true, example: "EMP-4417" },
   *     office:     { type: "string", index: true },
   *   }
   *
   * Types: string, number, boolean, date. Only `index: true` fields are
   * indexed — an unused index costs writes on every record. A name that
   * collides with a reserved JWT claim (iat, exp, nbf, iss, aud, sub, jti)
   * is rejected here, at generate/doctor time, rather than at every login.
   *
   * If this project uses the IAM preset's AUTH_MODE=jwt, every field
   * declared here rides on the caller's access token so `authenticate` can
   * reconstruct the actor without a database read (core/iam/tokens.js).
   * That means it becomes base64-readable in an `Authorization` header —
   * visible in proxy access logs, browser storage and error reports.
   * Declaring a national ID, salary band or similar sensitive value here is
   * a considered choice, not a free one (CLAUDE.md §19.3).
   *
   * Under AUTH_MODE=dev (the default outside production), every declared
   * field is also populated on the local dev user from a DEV_USER_<FIELD>
   * environment variable (e.g. employeeId -> DEV_USER_EMPLOYEE_ID) — see
   * src/config/index.js.
   */
  actor: {},
};
