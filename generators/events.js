const { makeEventName } = require("../templates/core/events/eventEnvelope");
const { hasCopySync } = require("../utils/references");

/**
 * The events each standard action publishes: [single, bulk]. Custom action
 * events may not reuse any of them (utils/customActions.js derives its
 * STANDARD_EVENT_SUFFIXES from this).
 */
const ACTION_EVENTS = Object.freeze({
  create: ["CREATED", "BULK_CREATED"],
  update: ["UPDATED", "BULK_UPDATED"],
  archive: ["ARCHIVED", "BULK_ARCHIVED"],
  restore: ["RESTORED", "BULK_RESTORED"],
  // No bulk variant: a status change is always one record at a time.
  changeStatus: ["STATUS_CHANGED", null],
  delete: ["DELETED", "BULK_DELETED"],
});

/** Emits per-module event constants (§12.5) with §5.4 names. */
function generateEvents(spec) {
  const { naming, domain, actions, bulk } = spec;

  const entries = [];
  for (const [action, [single, bulkName]] of Object.entries(ACTION_EVENTS)) {
    if (!actions.includes(action)) continue;
    entries.push([
      single,
      makeEventName({ domain, entity: naming.singular, action: single }),
    ]);
    if (bulk && bulkName) {
      entries.push([
        bulkName,
        makeEventName({ domain, entity: naming.singular, action: bulkName }),
      ]);
    }
  }

  // Custom actions (design §1): a record or collection action publishes its
  // own event; a query publishes none, so contributes nothing here.
  for (const action of spec.customActions || []) {
    if (action.event) entries.push([action.event, action.eventName]);
  }

  // A module that keeps copies in step with their target (a `mode: "sync"`
  // ref) publishes one event per refresh that actually wrote something, so
  // the rewrite is audited like any other change (design §2).
  if (hasCopySync(spec)) {
    entries.push([
      "COPIES_SYNCED",
      makeEventName({ domain, entity: naming.singular, action: "COPIES_SYNCED" }),
    ]);
  }

  const lines = entries
    .map(([key, value]) => `  ${key}: ${JSON.stringify(value)},`)
    .join("\n");

  return `/**
 * Domain events published by the ${naming.singular} module (§5.4, §12.5).
 *
 * Names follow <DOMAIN>_<ENTITY>_<ACTION>. Use cases publish through these
 * constants; handlers subscribe to them. Never write the string inline.
 */
const ${naming.singular}Events = Object.freeze({
${lines}
});

module.exports = { ${naming.singular}Events };
`;
}

module.exports = { generateEvents, ACTION_EVENTS };
