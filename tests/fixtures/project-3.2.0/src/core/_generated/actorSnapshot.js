/* kimepop:generated — do not edit.
   Derived from kimepop.config.js. Re-run `kimepop generate` after changing it. */

/**
 * The actor snapshot's shape for this project (CLAUDE.md §7.2).
 *
 * CORE_FIELDS are what every system has. DECLARED_FIELDS come from the
 * `actor` block in kimepop.config.js — add a field there and re-run
 * `kimepop generate`.
 *
 * No imports: core reads this from both its mongoose-free and its
 * mongoose-bearing halves.
 */
const CORE_FIELDS = Object.freeze(["userId","fullName","email"]);

const DECLARED_FIELDS = Object.freeze({

});

const ACTOR_FIELDS = Object.freeze([...CORE_FIELDS, ...Object.keys(DECLARED_FIELDS)]);

module.exports = { CORE_FIELDS, DECLARED_FIELDS, ACTOR_FIELDS };
