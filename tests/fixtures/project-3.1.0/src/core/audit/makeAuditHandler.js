const { randomUUID } = require("crypto");
const { logger } = require("../logging/logger");

/**
 * Audit middleware for buildMakeHandlers (CLAUDE.md §16.3 — audit records are
 * written by event handlers, never by controllers or repositories).
 *
 * Pass the result into a module's handler `middleware` array and every
 * lifecycle and custom event on that module produces an audit record:
 *
 *   buildMakeHandlers({ ..., middleware: [makeAuditHandler({ entityType: "Asset" })] })
 *
 * Audit failures are logged and swallowed: an unwritable audit record must
 * not fail a request that already committed (§12.4).
 */
function makeAuditHandler({
  entityType,
  auditRepository = null,
  idField = null,
  log = logger,
}) {
  if (!entityType) throw new Error("makeAuditHandler requires entityType");

  const repository =
    auditRepository ?? require("./auditRepository").auditRepository;

  return async function auditMiddleware({ eventName, payload, context }) {
    try {
      const entity = payload?.entity ?? context?.getEntity?.(payload) ?? null;
      const key = idField || context?.idField;

      await repository.create({
        auditId: randomUUID(),
        actor: payload?.actor ?? null,
        action: eventName,
        entityType,
        entityId: entity && key ? entity[key] ?? null : null,
        previousValue: payload?.previous ?? null,
        newValue: entity,
        reason: payload?.reason ?? null,
        ipAddress: payload?.metadata?.ipAddress ?? null,
        userAgent: payload?.metadata?.userAgent ?? null,
        correlationId: payload?.correlationId ?? null,
        occurredAt: payload?.occurredAt ?? new Date(),
      });
    } catch (error) {
      log.error(
        {
          err: error?.message,
          eventName,
          entityType,
          eventId: payload?.eventId,
          correlationId: payload?.correlationId,
        },
        "Failed to write audit record"
      );
    }
  };
}

module.exports = { makeAuditHandler };
