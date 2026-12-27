const { config } = require("./config");
const { createApp } = require("./app");
const { connectDatabase, disconnectDatabase } = require("./db");
const { logger } = require("./core/logging/logger");

async function start() {
  await connectDatabase();

  const app = createApp();
  const server = app.listen(config.app.port, () => {
    logger.info(
      {
        port: config.app.port,
        env: config.app.env,
        docs: `http://localhost:${config.app.port}/docs`,
      },
      `${config.app.name} is listening`
    );
  });

  const shutdown = async (signal) => {
    logger.info({ signal }, "Shutting down");
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
    // Don't hang forever on in-flight requests.
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

start().catch((error) => {
  logger.error({ err: error?.stack || error?.message }, "Failed to start");
  process.exit(1);
});
