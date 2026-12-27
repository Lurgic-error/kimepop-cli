const { AppError, SystemError, isRetryableTransactionError } = require("./types");
const { logger } = require("../../logging/logger");

/**
 * Normalises anything a use case throws into a typed AppError so controllers
 * only ever deal with the taxonomy in §14.1. Always throws — never returns.
 */
function handleServiceError(error, contextMessage = "Operation failed") {
  if (error instanceof AppError) throw error;

  // A use case running in a caller's session is still inside that caller's
  // transaction: the driver has to see this error to retry it.
  if (isRetryableTransactionError(error)) throw error;

  logger.error(
    { err: error?.stack || error?.message, context: contextMessage },
    "Service error"
  );

  const wrapped = new SystemError(contextMessage);
  wrapped.originalError = error;
  throw wrapped;
}

module.exports = { handleServiceError };
