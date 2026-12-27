// Used by the generated server and the local console launcher. Keep the
// deadline referenced even if the database driver drops its last socket.
function handleShutdown(server, disconnect, logger) {
  let stopping = false;
  function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    logger?.info({ signal }, "Shutting down");
    const deadline = setTimeout(() => {
      logger?.error("Server shutdown timed out");
      process.exit(1);
    }, 10000);
    server.close(async (error) => {
      try {
        await disconnect();
      } catch {
        // Connection errors can contain driver details and credentials.
        logger?.error("Database disconnect failed");
        process.exit(1);
      }
      clearTimeout(deadline);
      process.exit(error ? 1 : 0);
    });
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

module.exports = { handleShutdown };
