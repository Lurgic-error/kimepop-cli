/**
 * Structured logger (CLAUDE.md §19).
 *
 * Wraps pino when it is installed and falls back to a JSON-on-stdout shim
 * otherwise, so `core` never hard-fails on a missing optional dependency.
 * Never log secrets: `redact` covers the usual carriers, and §19.3 fields
 * (passwords, tokens, national IDs, bank details) must never be passed in.
 */

const REDACT_PATHS = [
  "password",
  "passwordHash",
  "token",
  "accessToken",
  "refreshToken",
  "authorization",
  "req.headers.authorization",
  "req.headers.cookie",
  "*.password",
  "*.passwordHash",
  "*.token",
];

function makeFallbackLogger(level) {
  const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
  const threshold = LEVELS[level] ?? LEVELS.info;

  const write = (lvl) => (msgOrCtx, maybeMsg) => {
    if (LEVELS[lvl] < threshold) return;
    const [msg, context] =
      typeof msgOrCtx === "string" ? [msgOrCtx, {}] : [maybeMsg ?? "", msgOrCtx];
    const line = { level: lvl, time: new Date().toISOString(), msg, ...context };
    const stream = lvl === "error" || lvl === "warn" ? process.stderr : process.stdout;
    stream.write(`${JSON.stringify(line)}\n`);
  };

  const logger = {
    debug: write("debug"),
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
  };
  logger.child = (bindings = {}) => {
    const bound = {};
    for (const lvl of ["debug", "info", "warn", "error"]) {
      bound[lvl] = (msgOrCtx, maybeMsg) =>
        typeof msgOrCtx === "string"
          ? logger[lvl]({ ...bindings }, msgOrCtx)
          : logger[lvl]({ ...bindings, ...msgOrCtx }, maybeMsg);
    }
    bound.child = (more) => logger.child({ ...bindings, ...more });
    return bound;
  };
  return logger;
}

function createLogger({ level = process.env.LOG_LEVEL || "info", name } = {}) {
  try {
    // eslint-disable-next-line global-require
    const pino = require("pino");
    return pino({
      name,
      level,
      redact: { paths: REDACT_PATHS, censor: "[redacted]" },
    });
  } catch {
    return makeFallbackLogger(level);
  }
}

const logger = createLogger();

module.exports = { logger, createLogger, REDACT_PATHS };
