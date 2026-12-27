const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { makeAuditHandler } = require("../templates/core/audit/makeAuditHandler");
const buildMakeHandlersReal = require("../templates/core/builders/buildMakeHandlers");

// events/index.js's own `../../../core/events/eventEnvelope` require only
// resolves once copied into a generated project (same situation as
// authHandlers.js below), so its exact values are mirrored here as literals
// rather than required directly — the same approach
// tests/iamAuthUseCases.test.js's `deps.AuthEvents` fake already takes.
const AuthEvents = Object.freeze({
  LOGIN_SUCCEEDED: "IAM_AUTH_LOGIN_SUCCEEDED",
  LOGIN_FAILED: "IAM_AUTH_LOGIN_FAILED",
  REFRESHED: "IAM_AUTH_REFRESHED",
  LOGGED_OUT: "IAM_AUTH_LOGGED_OUT",
  SESSION_REUSE_DETECTED: "IAM_AUTH_SESSION_REUSE_DETECTED",
  SESSION_REVOCATION_FAILED: "IAM_AUTH_SESSION_REVOCATION_FAILED",
});

const AUTH_HANDLERS_TEMPLATE = path.join(
  __dirname,
  "..",
  "templates",
  "presets",
  "iam",
  "auth",
  "handlers",
  "authHandlers.js"
);

const AUTH_EVENTS_TEMPLATE = path.join(
  __dirname,
  "..",
  "templates",
  "presets",
  "iam",
  "auth",
  "events",
  "index.js"
);

/**
 * Review finding (Minor): nothing in this suite checked the REAL
 * events/index.js — every auth test (including the `AuthEvents` literal
 * above) mirrors its key/value pairs by hand, so a key rename in the real
 * file would break every use case that references `AuthEvents.SOMETHING`
 * while this entire suite stayed green, since nothing here would notice
 * the mismatch. `events/index.js`'s own module comment even warns that
 * `eventsHandler.publish` on an undefined event name fails silently.
 *
 * Loaded here through the real `../../../core/events/eventEnvelope`
 * (the actual `makeEventName` implementation, not a stand-in) — the one
 * require in this file that genuinely does resolve unchanged once copied
 * into a generated project, since `core/events/eventEnvelope.js` has no
 * further dependencies of its own that need stubbing beyond node's
 * built-in `crypto`.
 */
function loadRealAuthEvents() {
  const source = fs.readFileSync(AUTH_EVENTS_TEMPLATE, "utf8");
  const moduleObj = { exports: {} };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    require(id) {
      if (id === "../../../core/events/eventEnvelope") {
        return require("../templates/core/events/eventEnvelope");
      }
      throw new Error(`Unexpected require("${id}") from ${AUTH_EVENTS_TEMPLATE}`);
    },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: AUTH_EVENTS_TEMPLATE });
  return moduleObj.exports.AuthEvents;
}

/**
 * Review finding (Important 1): every auth audit row had `entityId: null`,
 * because `handlers/authHandlers.js` wired `makeAuditHandler` with no
 * `idField`, so it fell back to `buildMakeHandlers`' default
 * (`normalizeEntityName("auth").idField`, which is `"authId"` — a key
 * nothing on an auth event's `entity` ever carries). These tests cover the
 * fix from both ends:
 *
 *  - `makeAuditHandler` itself: given an explicit `idField`, does it
 *    actually resolve `entityId` from `entity[idField]`, in preference to
 *    whatever `context.idField` would otherwise supply? (unit test, the
 *    real function, a fake `auditRepository` passed explicitly so the
 *    real one — which needs mongoose — is never required)
 *  - `handlers/authHandlers.js` itself: does it actually pass
 *    `idField: "userId"` (not omit it, not some other key) to
 *    `makeAuditHandler`? (wiring test, the real shipped source, loaded via
 *    vm the same way tests/iamAuthUseCases.test.js and
 *    tests/iamPresetOverrides.test.js already load other authored preset
 *    files whose `../../../core` require only resolves once copied into a
 *    generated project)
 *
 * tests/iamAuthUseCases.test.js and tests/iamAuthChangePassword.test.js
 * separately cover the third leg: that the use cases actually populate
 * `entity: { userId }` (or, on login's unknown-email branch, the submitted
 * email — never a fabricated userId) rather than `entity: null`. All three
 * legs have to hold for a real audit record to end up with a real
 * `entityId`; this file cannot see the use cases and mustn't be read as
 * proof of them.
 */

test("makeAuditHandler resolves entityId from entity[idField] when idField is passed explicitly", async () => {
  const created = [];
  const auditRepository = {
    create: async (record) => {
      created.push(record);
    },
  };
  const middleware = makeAuditHandler({
    entityType: "Auth",
    idField: "userId",
    auditRepository,
  });

  await middleware({
    eventName: "IAM_AUTH_LOGIN_FAILED",
    payload: {
      entity: { userId: "u-1" },
      actor: null,
      reason: "wrong-password",
      occurredAt: new Date(),
    },
    // A truthy but WRONG context.idField (what buildMakeHandlers actually
    // derives for entityName "auth") — proves the explicit idField wins
    // rather than merely happening to agree with it.
    context: { idField: "authId" },
  });

  assert.equal(created.length, 1);
  assert.equal(
    created[0].entityId,
    "u-1",
    "the explicit idField must be used to read entityId off the entity payload"
  );
});

test("makeAuditHandler resolves entityId from the unknown-email stand-in value the same way", async () => {
  // login.js's unknown-email branch publishes entity: { userId: <the
  // submitted email> } — no real account exists to name, so the audit
  // trail identifies the target the same way metadata already does.
  const created = [];
  const auditRepository = { create: async (record) => created.push(record) };
  const middleware = makeAuditHandler({
    entityType: "Auth",
    idField: "userId",
    auditRepository,
  });

  await middleware({
    eventName: "IAM_AUTH_LOGIN_FAILED",
    payload: {
      entity: { userId: "nobody@example.org" },
      actor: null,
      reason: "unknown-email",
      occurredAt: new Date(),
    },
    context: { idField: "authId" },
  });

  assert.equal(created[0].entityId, "nobody@example.org");
});

test("makeAuditHandler falls back to context.idField (proving why the explicit auth wiring matters)", async () => {
  // Characterizes the bug this fix closes: WITHOUT an explicit idField,
  // makeAuditHandler reads whatever buildMakeHandlers derived for the
  // module's own entityName — "authId" for entityName "auth" — which is
  // never a key any auth event's `entity` payload carries. This is exactly
  // what produced entityId: null on every auth audit row before the fix.
  const created = [];
  const auditRepository = { create: async (record) => created.push(record) };
  const middleware = makeAuditHandler({ entityType: "Auth", auditRepository });

  await middleware({
    eventName: "IAM_AUTH_LOGIN_FAILED",
    payload: { entity: { userId: "u-1" }, occurredAt: new Date() },
    context: { idField: "authId" },
  });

  assert.equal(
    created[0].entityId,
    null,
    "without an explicit idField, entity.userId is never read — this is the bug, not a spec"
  );
});

test("the real events/index.js's AuthEvents has exactly the key set every use case and test in this suite assumes, with the real makeEventName values", () => {
  const realAuthEvents = loadRealAuthEvents();

  assert.deepEqual(
    Object.keys(realAuthEvents).sort(),
    Object.keys(AuthEvents).sort(),
    "a key added, removed, or renamed in the real file must be caught here, not discovered by every use case failing to publish silently"
  );

  for (const key of Object.keys(AuthEvents)) {
    assert.equal(
      realAuthEvents[key],
      AuthEvents[key],
      `AuthEvents.${key} must match the real makeEventName-derived value`
    );
  }

  // And the real derivation itself, not just the mirrored literal: domain
  // "iam", entity "auth" -> "IAM_AUTH_<ACTION>" via makeEventName.
  assert.equal(realAuthEvents.LOGIN_SUCCEEDED, "IAM_AUTH_LOGIN_SUCCEEDED");
  assert.ok(Object.isFrozen(realAuthEvents), "AuthEvents must be frozen, per §5.4/§12.5");
});

/**
 * Loads the real, unmodified authHandlers.js source with its
 * `../../../core`, `../../../core/logging/logger` and `../events` requires
 * substituted for what they resolve to once copied into a generated
 * project — same vm technique tests/iamAuthUseCases.test.js already uses.
 * `makeAuditHandler` is replaced with a capturing stub here (not the real
 * function) specifically to observe what authHandlers.js passes it,
 * without also exercising makeAuditHandler's own behavior — that is what
 * the direct unit tests above already do against the real function.
 */
function loadAuthHandlers({ makeAuditHandlerStub, buildMakeHandlers = buildMakeHandlersReal }) {
  const source = fs.readFileSync(AUTH_HANDLERS_TEMPLATE, "utf8");
  const moduleObj = { exports: {} };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    require(id) {
      if (id === "../../../core") {
        return { buildMakeHandlers, makeAuditHandler: makeAuditHandlerStub };
      }
      if (id === "../../../core/logging/logger") {
        return { logger: { warn: () => {}, error: () => {} } };
      }
      if (id === "../events") {
        return { AuthEvents };
      }
      throw new Error(`Unexpected require("${id}") from ${AUTH_HANDLERS_TEMPLATE}`);
    },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: AUTH_HANDLERS_TEMPLATE });
  return moduleObj.exports;
}

test("authHandlers.js wires makeAuditHandler with entityType: Auth and idField: userId", () => {
  const calls = [];
  const makeAuditHandlerStub = (options) => {
    calls.push(options);
    return async () => {};
  };

  const eventsHandler = { subscribe: () => {} };
  loadAuthHandlers({ makeAuditHandlerStub })({ eventsHandler });

  assert.equal(calls.length, 1, "makeAuditHandler must be called exactly once");
  assert.equal(calls[0].entityType, "Auth");
  assert.equal(
    calls[0].idField,
    "userId",
    "idField must be passed explicitly — buildMakeHandlers' derived default " +
      '("authId") matches nothing an auth event\'s entity payload carries'
  );
});

test("authHandlers.js's audit middleware, wired end to end with the real buildMakeHandlers, produces a real entityId for a LOGIN_FAILED event", async () => {
  // Combines both legs for real: the actual makeAuditHandler function (not
  // a stub) plumbed through the actual authHandlers.js wiring (not a
  // reimplementation of it), with only the audit repository faked out.
  const created = [];
  const auditRepository = { create: async (record) => created.push(record) };
  const realMakeAuditHandler = (options) =>
    makeAuditHandler({ ...options, auditRepository });

  const subscriptions = {};
  const eventsHandler = {
    subscribe: (eventName, handler) => {
      subscriptions[eventName] = handler;
    },
  };

  loadAuthHandlers({
    makeAuditHandlerStub: realMakeAuditHandler,
    buildMakeHandlers: buildMakeHandlersReal,
  })({ eventsHandler });

  const handler = subscriptions[AuthEvents.LOGIN_FAILED];
  assert.ok(handler, "authHandlers.js must subscribe to LOGIN_FAILED");

  await handler({
    eventName: AuthEvents.LOGIN_FAILED,
    entity: { userId: "u-1" },
    actor: null,
    reason: "wrong-password",
    occurredAt: new Date(),
  });

  assert.equal(created.length, 1);
  assert.equal(
    created[0].entityId,
    "u-1",
    "a LOGIN_FAILED audit record must identify the targeted account"
  );
});
