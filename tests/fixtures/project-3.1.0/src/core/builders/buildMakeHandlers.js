const { normalizeEntityName } = require("../utils/inflection");
const { logger } = require("../logging/logger");

/**
 * Subscribes side effects to a module's domain events (§12.3).
 *
 * Event names come from the module's own constants (`events`), not from a
 * second derivation here — deriving them twice is how subscribers end up
 * listening to names nothing publishes.
 *
 * `middleware` runs before every subscriber, on every lifecycle and custom
 * event, and runs even when no subscriber is registered — that is what makes
 * one line of audit wiring cover the whole module (§16.1).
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

  const withMiddleware =
    (eventName, handler = async () => {}) =>
    async (payload) => {
      try {
        for (const mw of middleware) {
          await mw({ eventName, payload, context });
        }
        await handler(payload, context);
      } catch (error) {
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
      }
    };

  const subscribed = [];

  for (const { key, event } of LIFECYCLE) {
    // Only subscribe to events this module actually publishes.
    const eventName = events?.[event] ?? (events ? null : `${eventPrefix}_${event}`);
    if (!eventName) continue;

    const handlers = subscribers[key]
      ? [].concat(subscribers[key])
      : [undefined];

    for (const handler of handlers) {
      eventsHandler.subscribe(eventName, withMiddleware(eventName, handler));
    }
    subscribed.push(eventName);
  }

  if (typeof custom === "function") {
    custom({
      subscribe(eventName, handler) {
        eventsHandler.subscribe(eventName, withMiddleware(eventName, handler));
        subscribed.push(eventName);
      },
      context,
    });
  }

  return Object.freeze({
    entity: singular,
    idField,
    eventPrefix,
    subscribedEvents: Object.freeze([...subscribed]),
  });
};
