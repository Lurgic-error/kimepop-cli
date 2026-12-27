const { normalizeEntityName } = require("../utils/inflection");
const { logger } = require("../logging/logger");

/**
 * Subscribes side effects to a module's domain events (§12.3).
 *
 * Event names come from the module's own constants (`events`), not from a
 * second derivation here — deriving them twice is how subscribers end up
 * listening to names nothing publishes.
 *
 * `middleware` runs once per published event, before that event's handlers,
 * for every event in the module's constants (lifecycle and custom-action
 * alike) and every event passed to `custom({ subscribe })`. It runs even when
 * no handler is registered — that is what makes one line of audit wiring
 * cover the whole module (§16.1).
 */
const LIFECYCLE = Object.freeze([
  { key: "onCreated", event: "CREATED" },
  { key: "onUpdated", event: "UPDATED" },
  { key: "onDeleted", event: "DELETED" },
  { key: "onArchived", event: "ARCHIVED" },
  { key: "onRestored", event: "RESTORED" },
  { key: "onStatusChanged", event: "STATUS_CHANGED" },
  { key: "onBulkCreated", event: "BULK_CREATED" },
  { key: "onBulkUpdated", event: "BULK_UPDATED" },
  { key: "onBulkDeleted", event: "BULK_DELETED" },
  { key: "onBulkArchived", event: "BULK_ARCHIVED" },
  { key: "onBulkRestored", event: "BULK_RESTORED" },
]);

module.exports = function buildMakeHandlers({
  entityName,
  eventsHandler,
  events = null,
  subscribers = {},
  middleware = [],
  custom = null,
}) {
  if (!entityName) throw new Error("buildMakeHandlers requires entityName");
  if (!eventsHandler?.subscribe) {
    throw new Error("buildMakeHandlers requires eventsHandler.subscribe");
  }

  const { singular, idField, eventPrefix } = normalizeEntityName(entityName);

  const unknownSubscribers = Object.keys(subscribers).filter(
    (key) => !LIFECYCLE.some((l) => l.key === key)
  );
  if (unknownSubscribers.length) {
    throw new Error(
      `buildMakeHandlers received unknown subscriber key(s): ${unknownSubscribers.join(", ")}. ` +
        `Valid keys: ${LIFECYCLE.map((l) => l.key).join(", ")}`
    );
  }

  const context = Object.freeze({
    entityName: singular,
    idField,
    eventPrefix,
    getEntity: (payload) => payload?.entity ?? null,
  });

  const logFailure = (error, eventName, payload) => {
    // §12.4 — a failing handler must never break the request that has
    // already committed. Log with enough context to trace it.
    logger.error(
      {
        err: error?.stack || error?.message,
        eventName,
        eventId: payload?.eventId,
        correlationId: payload?.correlationId,
        entityId: payload?.entity?.[idField],
      },
      "Event handler failed"
    );
  };

  // One dispatcher per event: middleware (audit) runs once, then every
  // handler registered for the event, in registration order. Every event in
  // the module's constants is dispatched — lifecycle or custom-action alike —
  // so a custom event is audited without a no-op subscription, and a custom()
  // subscription to an already-dispatched event adds a handler instead of a
  // second audit record.
  const dispatchers = new Map();
  const handlersFor = (eventName) => {
    if (!dispatchers.has(eventName)) dispatchers.set(eventName, []);
    return dispatchers.get(eventName);
  };

  if (events) {
    for (const eventName of Object.values(events)) {
      if (typeof eventName === "string" && eventName) handlersFor(eventName);
    }
  }

  for (const { key, event } of LIFECYCLE) {
    // Without constants, fall back to the derived lifecycle names; with them,
    // only events this module actually publishes.
    const eventName = events ? events[event] : `${eventPrefix}_${event}`;
    if (!eventName) continue;
    const handlers = handlersFor(eventName);
    if (subscribers[key]) handlers.push(...[].concat(subscribers[key]));
  }

  if (typeof custom === "function") {
    custom({
      subscribe(eventName, handler) {
        const handlers = handlersFor(eventName);
        if (typeof handler === "function") handlers.push(handler);
      },
      context,
    });
  }

  for (const [eventName, handlers] of dispatchers) {
    eventsHandler.subscribe(eventName, async (payload) => {
      try {
        for (const mw of middleware) {
          await mw({ eventName, payload, context });
        }
      } catch (error) {
        logFailure(error, eventName, payload);
      }
      for (const handler of handlers) {
        try {
          await handler(payload, context);
        } catch (error) {
          logFailure(error, eventName, payload);
        }
      }
    });
  }

  const subscribed = [...dispatchers.keys()];

  return Object.freeze({
    entity: singular,
    idField,
    eventPrefix,
    subscribedEvents: Object.freeze([...subscribed]),
  });
};
