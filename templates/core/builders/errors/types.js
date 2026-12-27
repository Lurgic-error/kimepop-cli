/**
 * Typed application errors per the enterprise standard.
 * Handlers (`handleControllerError`, `handleRepositoryError`,
 * `handleServiceError`) detect these by `instanceof` and map them
 * to standardized HTTP responses.
 */

class AppError extends Error {
  constructor(message, code, details = []) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.details = Array.isArray(details) ? details : [details];
  }
}

class ValidationError extends AppError {
  constructor(message, details = []) {
    super(message, "VALIDATION_ERROR", details);
  }
}

class AuthenticationError extends AppError {
  constructor(message = "Authentication failed", details = []) {
    super(message, "AUTHENTICATION_ERROR", details);
  }
}

class AuthorizationError extends AppError {
  constructor(message = "Not authorized", details = []) {
    super(message, "AUTHORIZATION_ERROR", details);
  }
}

class NotFoundError extends AppError {
  constructor(message = "Resource not found", details = []) {
    super(message, "NOT_FOUND", details);
  }
}

class ConflictError extends AppError {
  constructor(message, details = []) {
    super(message, "CONFLICT", details);
  }
}

class BusinessRuleError extends AppError {
  constructor(message, details = []) {
    super(message, "BUSINESS_RULE_ERROR", details);
  }
}

class ExternalServiceError extends AppError {
  constructor(message, details = []) {
    super(message, "EXTERNAL_SERVICE_ERROR", details);
  }
}

class SystemError extends AppError {
  constructor(message = "An unexpected error occurred", details = []) {
    super(message, "SYSTEM_ERROR", details);
  }
}

const STATUS_BY_CODE = Object.freeze({
  VALIDATION_ERROR: 400,
  AUTHENTICATION_ERROR: 401,
  AUTHORIZATION_ERROR: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  BUSINESS_RULE_ERROR: 422,
  EXTERNAL_SERVICE_ERROR: 502,
  SYSTEM_ERROR: 500,
});

/**
 * The labels MongoDB puts on an error that means "run this transaction (or
 * its commit) again" — a WriteConflict, a NoSuchTransaction, a failover.
 * `session.withTransaction` retries on exactly these, and only while it can
 * still see them: an error mapper that wraps one hides it from the driver.
 */
const RETRYABLE_TRANSACTION_LABELS = Object.freeze([
  "TransientTransactionError",
  "UnknownTransactionCommitResult",
]);

function isRetryableTransactionError(error) {
  if (!error) return false;
  return RETRYABLE_TRANSACTION_LABELS.some(
    (label) =>
      (typeof error.hasErrorLabel === "function" && error.hasErrorLabel(label)) ||
      (Array.isArray(error.errorLabels) && error.errorLabels.includes(label))
  );
}

module.exports = {
  AppError,
  ValidationError,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ConflictError,
  BusinessRuleError,
  ExternalServiceError,
  SystemError,
  STATUS_BY_CODE,
  isRetryableTransactionError,
};
