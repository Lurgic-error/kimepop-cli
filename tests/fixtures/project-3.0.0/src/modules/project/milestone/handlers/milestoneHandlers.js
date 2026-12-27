const { buildMakeHandlers, makeAuditHandler } = require("../../../../core");
const { MilestoneEvents } = require("../events");

/**
 * Side effects for Milestone lifecycle events (§12.3).
 *
 * The audit middleware runs for every event, so §16.1 is satisfied without
 * per-event wiring. Handlers must never throw into the request — buildMakeHandlers
 * catches and logs, but keep them defensive anyway.
 */
module.exports = function makeMilestoneHandlers({ eventsHandler }) {
  return buildMakeHandlers({
    entityName: "Milestone",
    eventsHandler,

    // Subscribe to the module's own event names, so a domain prefix in the
    // spec cannot desynchronise publishers from subscribers.
    events: MilestoneEvents,

    // Runs before every subscriber, on every lifecycle and custom event.
    middleware: [makeAuditHandler({ entityType: "Milestone" })],

    subscribers: {
      // onCreated: async (event, ctx) => { await notify(event.entity); },
      // onUpdated: async (event, ctx) => {},
      // onArchived: async (event, ctx) => {},
      // onRestored: async (event, ctx) => {},
      // onDeleted: async (event, ctx) => {},
    },

    // Subscriptions to this module's custom events, or to other modules'.
    custom({ subscribe }) {
      // subscribe(MilestoneEvents.SUBMITTED, async (event) => {});
    },
  });
};
