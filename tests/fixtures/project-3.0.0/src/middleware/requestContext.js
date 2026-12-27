const { randomUUID } = require("crypto");
const { logger } = require("../core/logging/logger");

/**
 * Attaches a correlation id and a request-scoped logger to every request.
 * The id flows into event payloads and audit records so one identifier
 * traces a request across the whole system (CLAUDE.md §16.2).
 */
function requestContext(req, res, next) {
  const correlationId = req.get("x-correlation-id") || randomUUID();
  req.correlationId = correlationId;
  req.log = logger.child({ correlationId });
  res.set("x-correlation-id", correlationId);
  next();
}

module.exports = { requestContext };
