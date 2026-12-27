const { buildMakeHandlers, makeAuditHandler } = require("../../../core");
const { TaskEvents } = require("../events");

/**
 * Side effects for Task lifecycle events (§12.3).
 *
 * The audit middleware runs for every event, so §16.1 is satisfied without
 * per-event wiring. Handlers must never throw into the request — buildMakeHandlers
 * catches and logs, but keep them defensive anyway.
 */
module.exports = function makeTaskHandlers({ eventsHandler }) {
  return buildMakeHandlers({
    entityName: "Task",
    eventsHandler,

    // Subscribe to the module's own event names, so a domain prefix in the
    // spec cannot desynchronise publishers from subscribers.
    events: TaskEvents,

    // Runs before every subscriber, on every lifecycle and custom event.
    middleware: [makeAuditHandler({ entityType: "Task" })],

    subscribers: {
      // onCreated: async (event, ctx) => { await notify(event.entity); },
      // onUpdated: async (event, ctx) => {},
      // onArchived: async (event, ctx) => {},
      // onRestored: async (event, ctx) => {},
      // onDeleted: async (event, ctx) => {},
    },

    // Subscriptions to this module's custom events, or to other modules'.
    custom({ subscribe }) {
      // subscribe(TaskEvents.SUBMITTED, async (event) => {});
    },
  });
};
