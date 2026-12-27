const { randomUUID } = require("node:crypto");
const { logger } = require("../logging/logger");
const monitor = require("../logging/traceMonitor").traceMonitor(process.env);

// Only this process issues audit correlation IDs. Remember the ID by request
// identity so a caller, old middleware or a body field cannot supply a receipt.
const issued = new WeakMap();

function ensureCorrelation(req, res) {
  let id = issued.get(req);
  if (!id) {
    id = randomUUID();
    issued.set(req, id);
    req.correlationId = id;
    req.log = logger.child({ correlationId: id });
    res.set("x-correlation-id", id);
    monitor.start(req, res, id);
  }
  return id;
}

module.exports = { ensureCorrelation };
