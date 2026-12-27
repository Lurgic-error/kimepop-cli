const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

/**
 * Important 2 review finding: `TRUST_PROXY=true` is Express's "trust every
 * proxy" setting. It reads `req.ip` off the leftmost `X-Forwarded-For` hop —
 * a header the CLIENT supplies — so a caller can simply set that header and
 * pick their own `req.ip`, bypassing the IAM auth preset's login rate
 * limiter and every `ipAddress` audit field from a single socket, with no
 * proxy involved. Both `templates/project/src/config/index.js.ejs` and
 * `app.js.ejs` previously warned only about leaving trust-proxy OFF; neither
 * said `true` specifically is the unsafe form (a hop count or CIDR list is
 * the safe one), and nothing warned at startup the way `AUTH_MODE=dev` does.
 *
 * `app.js.ejs` is plain JS despite the `.ejs` extension for this stretch of
 * the file (its EJS interpolation happens elsewhere, in the project name —
 * confirmed the same way tests/iamActorSnapshotTokenRoundTrip.test.js
 * confirms it for authenticate.js.ejs), so its real source is run here
 * through a `vm` sandbox with every `require` stubbed, the same technique.
 * The stubs are inert — the point of this test is only the module-scope
 * warning that runs on require, before `createApp()` is ever called — and
 * an explicit "unexpected require" throw catches a stub going stale if the
 * file's dependency list ever changes.
 */

const APP_FILE = path.join(
  __dirname,
  "..",
  "templates",
  "project",
  "src",
  "app.js.ejs"
);

const CONFIG_FILE = path.join(
  __dirname,
  "..",
  "templates",
  "project",
  "src",
  "config",
  "index.js.ejs"
);

function loadApp({ trustProxy }) {
  const source = fs.readFileSync(APP_FILE, "utf8");
  const wrapper = vm.runInThisContext(
    `(function (module, exports, require) {\n${source}\n})`,
    { filename: APP_FILE }
  );
  const moduleObj = { exports: {} };
  const warnings = [];
  const inert = () => ({});
  const fakeConfig = {
    app: {
      trustProxy,
      corsOrigins: ["*"],
      apiPrefix: "/api/v1",
    },
  };

  function fakeRequire(id) {
    switch (id) {
      case "express":
      case "helmet":
      case "cors":
      case "express-mongo-sanitize":
      case "swagger-ui-express":
        return inert;
      case "./config":
        return { config: fakeConfig };
      case "./docs":
        return { swaggerSpec: {} };
      case "./middleware/requestContext":
        return { requestContext: inert };
      case "./middleware/authenticate":
        return { authenticate: inert };
      case "./middleware/errorHandler":
        return { errorHandler: inert, notFound: inert };
      case "./modules":
        return { loadModules: inert, mountModules: inert };
      case "./core/utils/controllerCallback":
        return { makeControllerCallback: inert };
      case "./core/events":
        return { eventsHandler: {} };
      case "./core/logging/logger":
        return {
          logger: {
            warn: (msg) => warnings.push(msg),
            error() {},
            info() {},
          },
        };
      case "./db":
        return { mongoose: {} };
      default:
        throw new Error(`Unexpected require("${id}") from app.js.ejs`);
    }
  }

  wrapper(moduleObj, moduleObj.exports, fakeRequire);
  return { warnings, createApp: moduleObj.exports.createApp };
}

/**
 * Minor review finding: `parseTrustProxy` had zero direct coverage.
 * `tests/trustProxyWarning.test.js`'s own `loadApp` above injects an
 * ALREADY-PARSED value (`trustProxy: true`) into a fake config, which
 * proves nothing about the parsing function itself — deleting
 * `if (raw === "true") return true;` from the real file left the whole
 * suite green, because nothing anywhere called the real function with the
 * raw string `"true"` a real .env file actually contains. Loaded the same
 * `vm` way `loadApp` loads app.js.ejs, since config/index.js.ejs also
 * requires things (`dotenv`, the generated actor-fields module) that do not
 * exist relative to this repo's own test file.
 */
function loadConfigModule() {
  const source = fs.readFileSync(CONFIG_FILE, "utf8");
  const wrapper = vm.runInThisContext(
    `(function (module, exports, require, __dirname, __filename) {\n${source}\n})`,
    { filename: CONFIG_FILE }
  );
  const moduleObj = { exports: {} };

  function fakeRequire(id) {
    switch (id) {
      case "path":
        return require("path");
      case "dotenv":
        return { config: () => {} };
      case "../core/_generated/actorSnapshot":
        return { ACTOR_FIELDS: ["userId", "fullName", "email"] };
      default:
        throw new Error(`Unexpected require("${id}") from config/index.js.ejs`);
    }
  }

  wrapper(moduleObj, moduleObj.exports, fakeRequire, path.dirname(CONFIG_FILE), CONFIG_FILE);
  return moduleObj.exports;
}

test("parseTrustProxy: unset or empty resolves to false", () => {
  const { parseTrustProxy } = loadConfigModule();
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy(""), false);
});

test("parseTrustProxy: the literal string \"true\" resolves to the boolean true", () => {
  // The direct regression test for the Minor finding: deleting
  // `if (raw === "true") return true;` makes this fail (it falls through
  // to the final `return raw`, returning the STRING "true" instead of the
  // boolean), while every other test in this suite still passes.
  const { parseTrustProxy } = loadConfigModule();
  assert.equal(parseTrustProxy("true"), true);
  assert.notEqual(typeof parseTrustProxy("true"), "string");
});

test("parseTrustProxy: the literal string \"false\" resolves to the boolean false", () => {
  const { parseTrustProxy } = loadConfigModule();
  assert.equal(parseTrustProxy("false"), false);
});

test("parseTrustProxy is case-insensitive: \"True\"/\"TRUE\"/\"False\" resolve the same as their lowercase form", () => {
  // Minor finding: TRUST_PROXY=True previously fell through to `return raw`
  // (the string "True"), which Express's `app.set("trust proxy", ...)`
  // rejects at startup with "invalid IP address: True" — a case mismatch
  // crashed the app instead of doing what the operator plainly meant.
  const { parseTrustProxy } = loadConfigModule();
  assert.equal(parseTrustProxy("True"), true);
  assert.equal(parseTrustProxy("TRUE"), true);
  assert.equal(parseTrustProxy(" true "), true);
  assert.equal(parseTrustProxy("False"), false);
  assert.equal(parseTrustProxy("FALSE"), false);
});

test("parseTrustProxy: a numeric hop count resolves to a Number", () => {
  const { parseTrustProxy } = loadConfigModule();
  assert.equal(parseTrustProxy("1"), 1);
  assert.equal(typeof parseTrustProxy("1"), "number");
  assert.equal(parseTrustProxy("2"), 2);
});

test("parseTrustProxy: anything else (a preset name, a CIDR list) passes through unchanged", () => {
  const { parseTrustProxy } = loadConfigModule();
  assert.equal(parseTrustProxy("loopback"), "loopback");
  assert.equal(parseTrustProxy("10.0.0.0/8"), "10.0.0.0/8");
});

test("TRUST_PROXY=true logs a startup warning naming the bypass", () => {
  const { warnings } = loadApp({ trustProxy: true });

  assert.equal(warnings.length, 1, "exactly one warning must fire when trustProxy is the literal true");
  assert.match(warnings[0], /TRUST_PROXY=true/);
  assert.match(warnings[0], /X-Forwarded-For/);
  assert.match(warnings[0], /rate limiter/);
});

test("TRUST_PROXY unset (false) does not warn", () => {
  const { warnings } = loadApp({ trustProxy: false });
  assert.deepEqual(warnings, []);
});

test("TRUST_PROXY set to a hop count (the safe form) does not warn", () => {
  const { warnings } = loadApp({ trustProxy: 1 });
  assert.deepEqual(warnings, []);
});

test("TRUST_PROXY set to a CIDR list (the safe form) does not warn", () => {
  const { warnings } = loadApp({ trustProxy: "10.0.0.0/8" });
  assert.deepEqual(warnings, []);
});

test("both templates document that TRUST_PROXY=true, specifically, is the unsafe form — not just that leaving it off is unsafe", () => {
  const appSource = fs.readFileSync(APP_FILE, "utf8");
  const configSource = fs.readFileSync(
    path.join(__dirname, "..", "templates", "project", "src", "config", "index.js.ejs"),
    "utf8"
  );

  for (const source of [appSource, configSource]) {
    assert.match(
      source,
      /TRUST_PROXY=true|trustProxy.*true.*unsafe|literal `true`/i,
      "must call out true specifically as the unsafe form, not only warn about leaving it off"
    );
  }

  assert.match(appSource, /logger\.warn/);
  assert.match(appSource, /trustProxy === true/);
});
