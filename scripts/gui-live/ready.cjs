const { setTimeout: wait } = require("node:timers/promises");

// Go accepts a configured port. Node reports the port it actually bound
// after database initialization. A listener alone is not a readiness result.
module.exports = async function ready(child, port, timeout = 45000) {
  const end = performance.now() + timeout;
  let failure;
  function failed() {
    failure = new Error("The generated service could not start.");
  }
  function bound(message) {
    if (!port && Number.isInteger(message?.port) && message.port > 0 && message.port <= 65535)
      port = message.port;
  }
  child.once("error", failed);
  child.on("message", bound);
  try {
    while (performance.now() < end) {
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode !== null)
        throw Error(
          "Generated service exited before readiness (" + (child.exitCode ?? child.signalCode) + ").",
        );
      if (port) {
        const origin = "http://127.0.0.1:" + port;
        try {
          const ms = Math.min(1500, Math.ceil(end - performance.now()));
          if (ms <= 0) break;
          const response = await fetch(origin + "/health", {
            redirect: "error",
            signal: AbortSignal.timeout(ms),
          });
          await response.body?.cancel();
          if (response.ok && child.exitCode === null && child.signalCode === null) return origin;
        } catch {
          /* The process may still be binding its database and listener. */
        }
      }
      await wait(Math.min(120, Math.max(0, end - performance.now())));
    }
    throw Error(port ? "Generated service health check timed out." : "Generated service listener timed out.");
  } finally {
    child.off("message", bound);
    child.off("error", failed);
  }
};
