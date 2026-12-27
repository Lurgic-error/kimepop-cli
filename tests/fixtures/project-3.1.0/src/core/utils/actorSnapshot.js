const { ACTOR_FIELDS, CORE_FIELDS, DECLARED_FIELDS } = require("../_generated/actorSnapshot");

/**
 * Actor snapshot (CLAUDE.md §7.2) — who acted, frozen at the moment of the
 * action, so audit history survives later changes to the user's profile.
 *
 * The field list is derived from kimepop.config.js. Core contributes only
 * userId, fullName and email; anything domain-specific is declared per
 * project, because not every system built with kimepop has employees.
 *
 * Deliberately free of any mongoose import: this runs in controllers and
 * entities, which must not depend on the persistence layer (§3.3).
 *
 * This is also a security boundary. Whatever auth middleware attached to
 * `req.user` is reduced to exactly these fields, so credentials and tokens
 * riding on the user object never reach entities, the database or event
 * payloads (§19.3).
 */

/** Common spellings for the core fields, tried in order. */
const ALIASES = Object.freeze({
  userId: ["userId", "id", "_id"],
  fullName: ["fullName", "name"],
  email: ["email"],
});

function readField(user, name) {
  for (const key of ALIASES[name] || [name]) {
    const value = user[key];
    if (value === undefined || value === null) continue;
    // A Mongo ObjectId is an object with a toString() and must be flattened
    // to a plain string. A Date is also an object with a toString(), but an
    // actor field declared as `date` must survive the reducer as a Date, not
    // get mangled into calendar text — so only non-Date objects are
    // stringified here.
    if (typeof value === "object" && !(value instanceof Date) && typeof value.toString === "function") {
      return value.toString();
    }
    // A date-typed declared field round-trips asymmetrically through a JWT:
    // jwt.sign serialises a Date to an ISO string, and the authenticate
    // middleware's toUser reads claims back verbatim, so a snapshot built
    // from `req.user` after a token round trip would otherwise hold a
    // string where the login-time snapshot held a Date — and that string
    // would then be written into a mongoose Date field. Coercing it back
    // here, in the one place every caller of makeActorSnapshot goes
    // through, keeps every snapshot's date-typed fields Date instances
    // regardless of whether the user object came straight from a database
    // read or from decoded JWT claims.
    if (DECLARED_FIELDS[name]?.type === "Date" && typeof value === "string") {
      const asDate = new Date(value);
      if (!Number.isNaN(asDate.getTime())) return asDate;
    }
    return value;
  }
  return null;
}

function makeActorSnapshot(user) {
  if (user == null) return null;

  if (typeof user !== "object") {
    return Object.fromEntries(
      ACTOR_FIELDS.map((name) => [name, name === "userId" ? String(user) : null])
    );
  }

  return Object.fromEntries(
    ACTOR_FIELDS.map((name) => [name, readField(user, name)])
  );
}

module.exports = { makeActorSnapshot, ACTOR_FIELDS, CORE_FIELDS, DECLARED_FIELDS };
