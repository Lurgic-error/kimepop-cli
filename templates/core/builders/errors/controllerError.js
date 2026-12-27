const { AppError, STATUS_BY_CODE } = require("./types");
const { logger } = require("../../logging/logger");

const isProduction = () => process.env.NODE_ENV === "production";

function envelope(statusCode, message, code, details = [], extra = {}) {
  return {
    statusCode,
    body: {
      success: false,
      message,
      error: { code, details },
    },
    ...extra,
  };
}

/**
 * Maps any thrown error onto the standard failure envelope (§14.2, §17.2).
 *
 * Unrecognised errors return a generic message: §14.3 forbids exposing
 * internals to clients. Logs identify the request without copying input
 * from a validation message or an underlying driver exception.
 */
function handleControllerError(error, context = {}) {
  const log = context.log ?? logger;

  if (error instanceof AppError) {
    // Expected, already-classified failures — logged at warn, not error.
    log.warn(
      { code: error.code, correlationId: context.correlationId },
      "Request rejected"
    );
    return envelope(
      STATUS_BY_CODE[error.code] || 500,
      error.message,
      error.code,
      error.details
    );
  }

  if (error?.name === "ValidationError" && error.errors) {
    const details = Object.values(error.errors).map((e) => e.message);
    return envelope(400, "Validation failed", "VALIDATION_ERROR", details);
  }

  if (error?.name === "CastError") {
    return envelope(400, "Invalid identifier format", "VALIDATION_ERROR");
  }

  if (error?.name === "MongoServerError" && error.code === 11000) {
    return envelope(
      409,
      "A record with this value already exists.",
      "CONFLICT"
    );
  }

  if (error?.name === "TokenExpiredError" || error?.name === "JsonWebTokenError") {
    return envelope(
      401,
      "Session expired. Please sign in again.",
      "AUTHENTICATION_ERROR",
      [],
      { clearedCookie: "refreshToken" }
    );
  }

  log.error(
    {
      correlationId: context.correlationId,
    },
    "Unhandled controller error"
  );

  return envelope(
    500,
    isProduction()
      ? "An unexpected error occurred."
      : error?.message || "An unexpected error occurred.",
    "SYSTEM_ERROR"
  );
}

module.exports = { handleControllerError };
