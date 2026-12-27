const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const mongoSanitize = require("express-mongo-sanitize");
const swaggerUi = require("swagger-ui-express");

const { config } = require("./config");
const { swaggerSpec } = require("./docs");
const { requestContext } = require("./middleware/requestContext");
const { authenticate } = require("./middleware/authenticate");
const { errorHandler, notFound } = require("./middleware/errorHandler");
const { loadModules, mountModules } = require("./modules");
const { makeControllerCallback } = require("./core/utils/controllerCallback");
const { eventsHandler } = require("./core/events");
const { logger } = require("./core/logging/logger");
const { mongoose } = require("./db");

// TRUST_PROXY=true is Express's "trust every proxy" setting: it reads
// req.ip from the leftmost X-Forwarded-For hop, which is exactly the part
// of that header a CLIENT supplies and can set to anything it likes. That
// is a direct bypass, not just a misconfiguration — it hands a caller the
// ability to pick their own key for the IAM auth preset's login rate
// limiter and every `ipAddress` audit field, from a single socket, with no
// proxy involved at all. A hop count (e.g. `1`) or a CIDR list of your
// actual proxy addresses is the safe form; `true` is not. Same shape as the
// AUTH_MODE=dev warning in middleware/authenticate.js — a loud, cheap,
// startup-time signal rather than a silent security gap.
if (config.app.trustProxy === true) {
  logger.warn(
    "TRUST_PROXY=true trusts the X-Forwarded-For header from ANY caller, not just your own proxy — a client can set that header itself and choose its own req.ip, bypassing the login rate limiter and every ipAddress audit field. Set TRUST_PROXY to a hop count (e.g. 1) or a CIDR list of your actual proxy addresses instead."
  );
}

/**
 * Builds the Express app without listening, so tests can drive it with
 * supertest and the server bootstrap in index.js stays trivial.
 */
function createApp() {
  const app = express();

  app.disable("x-powered-by");
  // Off by default (see config.app.trustProxy / TRUST_PROXY). Enable it
  // whenever this app runs behind a reverse proxy or load balancer —
  // otherwise `req.ip` resolves to the proxy's own address for every
  // caller, which collapses the IAM auth preset's login rate limiter and
  // every `ipAddress` audit field onto a single value regardless of who
  // actually made the request. Set it to a hop count or a CIDR list of your
  // proxy's own address(es), never to the bare literal `true` — see the
  // startup-warning comment above `config.app.trustProxy`'s use above, and
  // parseTrustProxy's own doc comment in ./config/index.js, for why `true`
  // is the unsafe form.
  app.set("trust proxy", config.app.trustProxy);
  app.use(helmet());
  app.use(cors({ origin: config.app.corsOrigins }));
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true }));
  app.use(mongoSanitize());
  app.use(requestContext);

  app.get("/health", (_req, res) =>
    res.json({
      status: "ok",
      name: config.app.name,
      env: config.app.env,
      database: mongoose.connection.readyState === 1 ? "connected" : "down",
    })
  );

  app.use("/docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));
  app.get("/docs.json", (_req, res) => res.json(swaggerSpec));

  // Dependencies every module receives. Add shared services here and they
  // become available to every module without touching module code.
  const moduleDeps = {
    makeControllerCallback,
    eventsHandler,
    authenticate,
    mongoose,
    logger,
    config,
  };

  const modules = loadModules(moduleDeps);
  mountModules(app, modules, { apiPrefix: config.app.apiPrefix });

  app.use(notFound);
  app.use(errorHandler);

  app.locals.modules = modules;
  return app;
}

module.exports = { createApp };
