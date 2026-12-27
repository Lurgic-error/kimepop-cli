/**
 * Structured logger (CLAUDE.md §19).
 *
 * Wraps pino when it is installed and falls back to a JSON-on-stdout shim
 * otherwise, so `core` never hard-fails on a missing optional dependency.
 * Use fixed messages and structured context. Neither sink can distinguish
 * sensitive information interpolated into an arbitrary string.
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

// Apply the same privacy rules to child bindings and per-event metadata.
// A shallow list of Pino paths cannot cover arrays or variable nesting.
const masked = "[redacted]";
const credentials = /password|passphrase|token|secret|authorization|cookie|apikey|privatekey|signingkey|credential|connectionstring|databaseurl|mongouri|recoverycode|passcode/;
// Match OTP fields across casing and separators without swallowing unrelated
// words like "footprint" or the boundary between "root" and "Project".
const otp = /^(?:otp|totp)|otp(?:$|auth|challenge|code|counter|digits|hash|seed|setup|uri|value|[0-9])/;
const personal = /nationalid|bank|iban|cardnumber|ssn|email|fullname|phone|ipaddress|dateofbirth|filecontent|^file(s|data)?$/;
const unstructured = /body|headers|payload|^((request|response|req|res)|reason|err|error|stack|context)$/;

function clean(value, depth = 0, visited = new WeakSet()) {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function") return masked;
  if (!value || typeof value !== "object") return value;
  if (depth >= 8 || visited.has(value)) return masked;
  visited.add(value);
  // Avoid custom serializers, getters, raw driver errors and file bytes.
  const proto = Object.getPrototypeOf(value);
  const list = Array.isArray(value);
  if (!list && proto !== Object.prototype && proto !== null) return masked;
  // A single high numeric key can expand to millions of nulls in JSON.
  if (list && value.length > 256) return masked;
  const keys = Object.keys(value);
  if (keys.length > 256) return masked;
  const result = list ? [] : {};
  for (const key of keys) {
    if (key === "__proto__" || key === "hasOwnProperty" || key === "toJSON") continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    const name = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    result[key] = credentials.test(name) || otp.test(name) || personal.test(name) || unstructured.test(name) ||
      !descriptor || !Object.hasOwn(descriptor, "value")
      ? masked
      : clean(descriptor.value, depth + 1, visited);
  }
  return result;
}

// Accept both logger.info(context, message) and logger.info(message, context).
function prepare(args) {
  if (args.length === 2 && typeof args[0] === "string" && args[1] &&
    typeof args[1] === "object" && !/%[doOsj]/.test(args[0]))
    return [clean(args[1]), args[0]];
  return args.map((value) => clean(value));
}

function makeFallbackLogger(level, bindings = {}) {
  const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: Infinity };
  const threshold = LEVELS[level] ?? LEVELS.info;

  const write = (lvl) => (...args) => {
    if (LEVELS[lvl] < threshold) return;
    const [msgOrCtx, maybeMsg] = prepare(args);
    const [msg, context] =
      typeof msgOrCtx === "string" ? [msgOrCtx, {}] : [maybeMsg ?? "", msgOrCtx];
    const line = { ...bindings, ...context, level: lvl, time: new Date().toISOString(), msg };
    const stream = lvl === "error" || lvl === "warn" ? process.stderr : process.stdout;
    stream.write(`${JSON.stringify(line)}\n`);
  };

  const logger = {
    debug: write("debug"),
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
  };
  logger.child = (more = {}) => makeFallbackLogger(level, { ...bindings, ...clean(more) });
  return logger;
}

function createLogger({ level = process.env.LOG_LEVEL || "info", name } = {}) {
  try {
    // eslint-disable-next-line global-require
    const pino = require("pino");
    const output = pino({
      name,
      level,
      hooks: { logMethod(args, send) { return send.apply(this, prepare(args)); } },
      redact: { paths: REDACT_PATHS, censor: masked },
    });
    // Pino children inherit these methods, but format their bindings once
    // before the hooks for individual messages run.
    const child = output.child;
    output.child = function (bindings, options) {
      return child.call(this, clean(bindings), options);
    };
    const setBindings = output.setBindings;
    if (setBindings) output.setBindings = function (bindings) {
      return setBindings.call(this, clean(bindings));
    };
    return output;
  } catch {
    return makeFallbackLogger(level);
  }
}

const logger = createLogger();

module.exports = { logger, createLogger, REDACT_PATHS };
