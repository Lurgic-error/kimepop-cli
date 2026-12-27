const mongoose = require("mongoose");
const { config } = require("./config");
const { logger } = require("./core/logging/logger");

mongoose.set("strictQuery", true);

async function connectDatabase() {
  mongoose.connection.on("connected", () =>
    logger.info("MongoDB connected")
  );
  mongoose.connection.on("error", (err) =>
    logger.error({ err: err?.message }, "MongoDB connection error")
  );
  mongoose.connection.on("disconnected", () =>
    logger.warn("MongoDB disconnected")
  );

  await mongoose.connect(config.database.uri, config.database.options);
  return mongoose.connection;
}

async function disconnectDatabase() {
  if (mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
}

module.exports = { connectDatabase, disconnectDatabase, mongoose };
