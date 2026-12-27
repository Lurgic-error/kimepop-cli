const { handleControllerError } = require("../core/builders/errors");

/** Terminal error middleware — one envelope for every unhandled failure. */
function errorHandler(error, req, res, _next) {
  const { statusCode, body } = handleControllerError(error, {
    log: req.log,
    correlationId: req.correlationId,
  });
  res.status(statusCode).json(body);
}

function notFound(req, res) {
  res.status(404).json({
    success: false,
    message: `No route matches ${req.method} ${req.originalUrl}`,
    error: { code: "NOT_FOUND", details: [] },
  });
}

module.exports = { errorHandler, notFound };
