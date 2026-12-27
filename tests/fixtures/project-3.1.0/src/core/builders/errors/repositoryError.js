const mongoose = require("mongoose");
const {
  AppError,
  NotFoundError,
  ValidationError,
  ConflictError,
  SystemError,
} = require("./types");
const { logger } = require("../../logging/logger");

/** Maps driver/ODM failures onto the §14.1 taxonomy. Always throws. */
function handleRepositoryError(error, defaultMessage = "Operation failed") {
  if (error instanceof AppError) throw error;

  if (error instanceof mongoose.Error.ValidationError) {
    const details = Object.values(error.errors).map((e) => e.message);
    throw new ValidationError("Validation failed", details);
  }

  if (error instanceof mongoose.Error.CastError) {
    throw new ValidationError(`Invalid value for ${error.path}`);
  }

  if (error instanceof mongoose.Error.DocumentNotFoundError) {
    throw new NotFoundError("Resource not found");
  }

  if (error?.code === 11000) {
    const field = Object.keys(error.keyPattern || {}).join(", ");
    throw new ConflictError(
      "A record with this value already exists.",
      field ? [field] : []
    );
  }

  logger.error(
    { err: error?.stack || error?.message, context: defaultMessage },
    "Repository error"
  );
  throw new SystemError(defaultMessage);
}

module.exports = { handleRepositoryError };
