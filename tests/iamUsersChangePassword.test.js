const test = require("node:test");
const assert = require("node:assert/strict");

const buildChangePassword = require("../templates/presets/iam/overrides/users/use-cases/changePassword");
const { AuthenticationError } = require("../templates/core/builders/errors/types");

/**
 * Task 7 review fix 2: an auth-critical lookup must not key on the mutable,
 * unique-indexed `email` claim — a token minted before an email change
 * still carries the stale address, and because the index is unique that
 * stale address can later belong to a DIFFERENT account. changePassword.js
 * must resolve the account by `actor.userId` via
 * `userRepository.findForAuthenticationById`, never `actor.email` via
 * `findForAuthentication`.
 */

// Mirrors the real handleServiceError's actual contract (templates/core/
// builders/errors/serviceError.js): rethrow an AppError unchanged, wrap
// anything else. A fake that instead swallowed or altered an AppError would
// be more permissive than the real collaborator and could hide a defect.
function handleServiceError(error) {
  if (error instanceof AuthenticationError) throw error;
  throw new Error(`Wrapped: ${error.message}`);
}

function makeFakes({ storedUser } = {}) {
  const calls = { findForAuthenticationById: [], findForAuthentication: [], updateById: [] };
  const published = [];

  const userRepository = {
    async findForAuthenticationById(userId) {
      calls.findForAuthenticationById.push(userId);
      return storedUser && storedUser.userId === userId ? { ...storedUser } : null;
    },
    // Present so a regression back to email-keyed lookup is caught loudly,
    // not silently — the real repository still exposes this method for
    // login, so an accidental call here must be observable.
    async findForAuthentication(email) {
      calls.findForAuthentication.push(email);
      return null;
    },
    async updateById(userId, changes) {
      calls.updateById.push({ userId, changes });
      return { ...storedUser, ...changes };
    },
  };

  const deps = {
    userRepository,
    hashPassword: async (pw) => `hashed(${pw})`,
    verifyPassword: async (pw, hash) => hash === `hashed(${pw})`,
    eventsHandler: { publish: (name, payload) => published.push({ name, payload }) },
    UserEvents: { PASSWORD_CHANGED: "IAM_USER_PASSWORD_CHANGED" },
    makeEvent: (e) => e,
    handleServiceError,
    AuthenticationError,
  };

  return { deps, calls, published };
}

const ACTOR = { userId: "u-1", fullName: "Grace Mushi", email: "grace@example.org" };

test("looks the account up by actor.userId, not actor.email", async () => {
  const { deps, calls } = makeFakes({
    storedUser: { userId: "u-1", passwordHash: "hashed(old-pass)" },
  });
  const changePassword = buildChangePassword(deps);

  await changePassword({ actor: ACTOR, currentPassword: "old-pass", newPassword: "new-pass-long" });

  assert.deepEqual(calls.findForAuthenticationById, ["u-1"]);
  assert.deepEqual(calls.findForAuthentication, [], "must never look the account up by email");
});

test("a correct current password updates the hash and publishes PASSWORD_CHANGED", async () => {
  const { deps, calls, published } = makeFakes({
    storedUser: { userId: "u-1", passwordHash: "hashed(old-pass)" },
  });
  const changePassword = buildChangePassword(deps);

  const result = await changePassword({
    actor: ACTOR,
    currentPassword: "old-pass",
    newPassword: "new-pass-long",
    correlationId: "corr-1",
  });

  assert.deepEqual(result, { changed: true });
  assert.equal(calls.updateById.length, 1);
  assert.equal(calls.updateById[0].userId, "u-1");
  assert.equal(calls.updateById[0].changes.passwordHash, "hashed(new-pass-long)");
  assert.equal(calls.updateById[0].changes.mustChangePassword, false);

  assert.equal(published.length, 1);
  assert.equal(published[0].name, "IAM_USER_PASSWORD_CHANGED");
  assert.deepEqual(published[0].payload.entity, { userId: "u-1" });
  assert.equal(published[0].payload.correlationId, "corr-1");
});

test("a wrong current password is refused and nothing is written", async () => {
  const { deps, calls } = makeFakes({
    storedUser: { userId: "u-1", passwordHash: "hashed(old-pass)" },
  });
  const changePassword = buildChangePassword(deps);

  await assert.rejects(
    () => changePassword({ actor: ACTOR, currentPassword: "wrong", newPassword: "new-pass-long" }),
    AuthenticationError
  );
  assert.equal(calls.updateById.length, 0);
});

test("a stale actor.userId that no longer resolves to an account is refused generically, not with a database error", async () => {
  // Simulates the very case Fix 2 exists for: the account behind userId is
  // gone/archived by the time this runs. Must fail the same generic way a
  // wrong password does, not leak whether the account exists.
  const { deps, calls } = makeFakes({ storedUser: null });
  const changePassword = buildChangePassword(deps);

  await assert.rejects(
    () => changePassword({ actor: ACTOR, currentPassword: "whatever", newPassword: "new-pass-long" }),
    AuthenticationError
  );
  assert.equal(calls.updateById.length, 0);
});

test("no password material — plaintext or hash — reaches the return value or the event payload", async () => {
  const { deps, published } = makeFakes({
    storedUser: { userId: "u-1", passwordHash: "hashed(old-pass)" },
  });
  const changePassword = buildChangePassword(deps);

  const result = await changePassword({
    actor: ACTOR,
    currentPassword: "old-pass",
    newPassword: "top-secret-new-password",
  });

  const serialized = JSON.stringify({ result, published });
  assert.ok(!serialized.includes("top-secret-new-password"));
  assert.ok(!serialized.includes("hashed("));
});
