const { randomUUID } = require("crypto");
const { normalizeEntityName } = require("../utils/inflection");

/**
 * Event naming (CLAUDE.md §5.4): <DOMAIN>_<ENTITY>_<ACTION>.
 * The domain segment is optional so single-domain projects stay terse,
 * but generated modules always supply it from their spec.
 */
function makeEventName({ domain, entity, action }) {
  const entityPart = normalizeEntityName(entity).eventPrefix;
  const domainPart = domain
    ? normalizeEntityName(domain).eventPrefix
    : null;
  const actionPart = String(action).toUpperCase();

  // Don't repeat the domain when it is the entity (e.g. domain "asset",
  // entity "asset" would otherwise yield ASSET_ASSET_CREATED).
  if (!domainPart || domainPart === entityPart) {
    return `${entityPart}_${actionPart}`;
  }
  return `${domainPart}_${entityPart}_${actionPart}`;
}

/**
 * Standard event payload (CLAUDE.md §12.2). Use cases publish through this
 * so every handler — audit included — can rely on the same shape.
 */
function makeEvent({
  eventName,
  actor = null,
  entity = null,
  previous = null,
  changes = null,
  reason = null,
  metadata = {},
  correlationId = null,
  occurredAt = new Date(),
  ...rest
}) {
  return Object.freeze({
    eventId: randomUUID(),
    eventName,
    actor,
    entity,
    previous,
    changes: require("../db/fieldPersistence").publicChanges(entity, changes),
    reason: require("../utils/removal").reason(reason),
    metadata,
    correlationId,
    occurredAt,
    ...rest,
  });
}

module.exports = { makeEventName, makeEvent, supportsTrash: true };
