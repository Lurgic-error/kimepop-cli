const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const buildMakeRepository = require("../templates/core/builders/buildMakeRepository");
// `templates/core/builders/errors/index.js` also pulls in repositoryError.js,
// which requires "mongoose" — a real dependency once copied into a
// generated project, but not one kimepop's own generator/test suite
// installs. `types.js` (BusinessRuleError and friends) has no such
// dependency, so import it directly rather than through the barrel.
const { BusinessRuleError } = require("../templates/core/builders/errors/types");

const USER_REPO_TEMPLATE = path.join(
  __dirname,
  "..",
  "templates",
  "presets",
  "iam",
  "overrides",
  "users",
  "repositories",
  "userRepository.js"
);
const SESSION_REPO_TEMPLATE = path.join(
  __dirname,
  "..",
  "templates",
  "presets",
  "iam",
  "overrides",
  "sessions",
  "repositories",
  "sessionRepository.js"
);
const DELETE_ROLE_TEMPLATE = path.join(
  __dirname,
  "..",
  "templates",
  "presets",
  "iam",
  "overrides",
  "roles",
  "use-cases",
  "deleteRole.js"
);

/**
 * Runs a preset override template's real source with `require("../../../core")`
 * (the path it resolves to once copied into a generated project) swapped for
 * the real core builder under test. This exercises the exact file that ships
 * — not a re-typed stand-in of it — against a fake mongoose model, so a
 * passing test proves the shipped repository returns a projected document,
 * not merely that its source text mentions the field.
 */
function loadRepositoryFactory(templateFile) {
  const source = fs.readFileSync(templateFile, "utf8");
  const moduleObj = { exports: {} };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    require(id) {
      if (id === "../../../core") return { buildMakeRepository };
      throw new Error(`Unexpected require("${id}") from ${templateFile}`);
    },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: templateFile });
  return moduleObj.exports;
}

function projectDoc(doc, projection) {
  if (!doc || !projection) return doc ? { ...doc } : doc;
  const out = { ...doc };
  for (const [key, value] of Object.entries(projection)) {
    if (value === 0 || value === false) delete out[key];
  }
  return out;
}

/** A minimal fake mongoose model shared by both repository tests below. */
function makeFakeModel(seedDocs, idField) {
  const store = new Map(seedDocs.map((d) => [d[idField], { ...d }]));

  function fakeQuery(run) {
    return {
      session() {
        return this;
      },
      lean() {
        return this;
      },
      exec: async () => run(),
    };
  }

  return {
    modelName: idField === "userId" ? "user" : "session",

    async create([data]) {
      const doc = { ...data };
      store.set(doc[idField], doc);
      // Mirrors real mongoose: Model.create(arrayOfDocs) resolves to an
      // array of documents, one per input.
      return [{ toObject: () => ({ ...doc }) }];
    },

    findOneAndUpdate(filter, update, options = {}) {
      return fakeQuery(() => {
        const found = [...store.values()].find((d) => d[idField] === filter[idField]);
        if (!found) return null;
        const merged = { ...found, ...(update.$set || {}) };
        store.set(found[idField], merged);
        return projectDoc(merged, options.projection);
      });
    },

    findOne(filter, projection) {
      return fakeQuery(() => {
        const found = [...store.values()].find((d) =>
          Object.entries(filter).every(([k, v]) => {
            if (k === "isArchived" || k === "revokedAt") return true; // not modelled here
            return d[k] === v;
          })
        );
        return projectDoc(found, projection);
      });
    },

    find() {
      return fakeQuery(() => [...store.values()].map((d) => projectDoc(d, null)));
    },
  };
}

function handleRepositoryError(error) {
  throw error;
}

/* ---------- Defect 1: users ---------- */

test("the shipped userRepository hides passwordHash on updateById, not just on reads", async () => {
  const makeUserRepository = loadRepositoryFactory(USER_REPO_TEMPLATE);
  const model = makeFakeModel(
    [{ userId: "u1", email: "grace@example.org", passwordHash: "scrypt$...", isArchived: false, version: 1 }],
    "userId"
  );
  const repository = makeUserRepository({ model, handleRepositoryError });

  const updated = await repository.updateById("u1", { fullName: "Grace M." });
  assert.equal("passwordHash" in updated, false, "PATCH /users/:userId must not return the hash");
});

test("the shipped userRepository hides passwordHash on archiveById and restoreById", async () => {
  const makeUserRepository = loadRepositoryFactory(USER_REPO_TEMPLATE);
  const model = makeFakeModel(
    [{ userId: "u1", email: "grace@example.org", passwordHash: "scrypt$...", isArchived: false, version: 1 }],
    "userId"
  );
  const repository = makeUserRepository({ model, handleRepositoryError });

  const archived = await repository.archiveById("u1", { isArchived: true, archiveReason: "left" });
  assert.equal("passwordHash" in archived, false, "PATCH /users/:userId/archive must not return the hash");

  const restored = await repository.restoreById("u1", { isArchived: false });
  assert.equal("passwordHash" in restored, false, "PATCH /users/:userId/restore must not return the hash");
});

test("findForAuthentication is still the one path that sees passwordHash", async () => {
  const makeUserRepository = loadRepositoryFactory(USER_REPO_TEMPLATE);
  const model = makeFakeModel(
    [{ userId: "u1", email: "grace@example.org", passwordHash: "scrypt$...", isArchived: false, version: 1 }],
    "userId"
  );
  const repository = makeUserRepository({ model, handleRepositoryError });

  const forAuth = await repository.findForAuthentication("grace@example.org");
  assert.equal(forAuth.passwordHash, "scrypt$...", "the auth flow must still be able to verify a password");
});

// Fix 2 (Task 7 review): change-password must key its auth-critical lookup
// on userId, not the mutable, unique-indexed email — a token minted before
// an email change carries the stale address, and a stale email can later
// belong to a *different* account. This test's fake model, unlike the
// shared makeFakeModel above, actually enforces the isArchived filter
// (makeFakeModel deliberately does not — see its "not modelled here"
// comment) precisely so this test cannot pass by accident if the real
// query ever dropped that guard.
test("findForAuthenticationById returns passwordHash keyed by userId and honors the isArchived guard", async () => {
  const makeUserRepository = loadRepositoryFactory(USER_REPO_TEMPLATE);
  const docs = [
    { userId: "u1", email: "grace@example.org", passwordHash: "scrypt$active", isArchived: false, version: 1 },
    { userId: "u2", email: "left@example.org", passwordHash: "scrypt$left", isArchived: true, version: 1 },
  ];
  const model = {
    modelName: "user",
    findOne(filter) {
      return {
        lean() {
          return this;
        },
        exec: async () => {
          const found = docs.find((d) => d.userId === filter.userId);
          if (!found) return null;
          const archivedExcluded = filter.isArchived && filter.isArchived.$ne === true;
          if (archivedExcluded && found.isArchived === true) return null;
          return { ...found };
        },
      };
    },
  };
  const repository = makeUserRepository({ model, handleRepositoryError });

  const active = await repository.findForAuthenticationById("u1");
  assert.equal(active.passwordHash, "scrypt$active", "must still return the hash for password verification");
  assert.equal(active.userId, "u1");

  const archived = await repository.findForAuthenticationById("u2");
  assert.equal(archived, null, "an archived account must not regain the ability to change its own password");

  const unknown = await repository.findForAuthenticationById("nobody");
  assert.equal(unknown, null);
});

/* ---------- Defect 2: sessions ---------- */

test("the shipped sessionRepository excludes refreshTokenHash by default, like userRepository excludes passwordHash", async () => {
  const makeSessionRepository = loadRepositoryFactory(SESSION_REPO_TEMPLATE);
  const model = makeFakeModel(
    [
      {
        sessionId: "s1",
        userId: "u1",
        refreshTokenHash: "hash-of-refresh-token",
        familyId: "f1",
        isArchived: false,
        version: 1,
      },
    ],
    "sessionId"
  );
  const repository = makeSessionRepository({ model, handleRepositoryError });

  const found = await repository.findById("s1");
  assert.equal("refreshTokenHash" in found, false, "GET /sessions/:sessionId must not return the hash");

  const archived = await repository.archiveById("s1", { isArchived: true, archiveReason: "logout" });
  assert.equal("refreshTokenHash" in archived, false, "archiving a session must not return the hash either");
});

test("findByRefreshTokenHash is the one path that sees refreshTokenHash", async () => {
  const makeSessionRepository = loadRepositoryFactory(SESSION_REPO_TEMPLATE);
  const model = makeFakeModel(
    [
      {
        sessionId: "s1",
        userId: "u1",
        refreshTokenHash: "hash-of-refresh-token",
        familyId: "f1",
        isArchived: false,
        version: 1,
      },
    ],
    "sessionId"
  );
  const repository = makeSessionRepository({ model, handleRepositoryError });

  const session = await repository.findByRefreshTokenHash("hash-of-refresh-token");
  assert.ok(session, "the auth flow must still be able to look a session up by its hash");
  assert.equal(session.sessionId, "s1");
});

/* ---------- Defect 4: a system role cannot be hard-deleted ---------- */

test("deleteRole refuses to delete a role marked isSystem", async () => {
  const buildDeleteRole = require(DELETE_ROLE_TEMPLATE);

  const roleRepository = {
    findById: async () => ({ roleId: "r1", name: "administrator", isSystem: true }),
    deleteById: async () => {
      throw new Error("deleteById must never be reached for a system role");
    },
  };
  const eventsHandler = { publish: () => {
    throw new Error("no event should be published when the delete is refused");
  } };

  const deleteRole = buildDeleteRole({
    roleRepository,
    eventsHandler,
    RoleEvents: { DELETED: "IAM_ROLE_DELETED" },
    makeEvent: (e) => e,
    assertCanAccessRole: () => true,
    enforcePolicy: require("../templates/core/utils/policy").enforcePolicy,
    handleServiceError: (error) => {
      throw error;
    },
    BusinessRuleError,
  });

  await assert.rejects(
    () => deleteRole({ roleId: "r1", actor: { userId: "a1" }, reason: "cleanup" }),
    (error) => {
      assert.ok(error instanceof BusinessRuleError, "must be a business-rule violation, not a generic error");
      assert.equal(error.code, "BUSINESS_RULE_ERROR");
      return true;
    }
  );
});

test("deleteRole still deletes a non-system role", async () => {
  const buildDeleteRole = require(DELETE_ROLE_TEMPLATE);

  let deleted = false;
  let published = null;
  const roleRepository = {
    findById: async () => ({ roleId: "r2", name: "auditor", isSystem: false }),
    deleteById: async () => {
      deleted = true;
      return { deleted: true, deletedCount: 1 };
    },
  };
  const eventsHandler = { publish: (name, payload) => { published = { name, payload }; } };

  const deleteRole = buildDeleteRole({
    roleRepository,
    eventsHandler,
    RoleEvents: { DELETED: "IAM_ROLE_DELETED" },
    makeEvent: (e) => e,
    assertCanAccessRole: () => true,
    enforcePolicy: require("../templates/core/utils/policy").enforcePolicy,
    handleServiceError: (error) => {
      throw error;
    },
    BusinessRuleError,
  });

  const result = await deleteRole({ roleId: "r2", actor: { userId: "a1" }, reason: "cleanup" });
  assert.equal(result.deleted, true);
  assert.equal(deleted, true);
  assert.ok(published, "an ordinary role delete must still publish RoleEvents.DELETED");
});

/* ---------- final wave: deleteRole calls the role policy (T7) ---------- */

test("deleteRole refuses when the role policy returns false, before the isSystem check and the delete", async () => {
  const buildDeleteRole = require(DELETE_ROLE_TEMPLATE);
  const { enforcePolicy } = require("../templates/core/utils/policy");
  const { AuthorizationError } = require("../templates/core/builders/errors/types");

  const seen = [];
  const deleteRole = buildDeleteRole({
    roleRepository: {
      findById: async () => ({ roleId: "r3", name: "auditor", isSystem: false }),
      deleteById: async () => {
        throw new Error("deleteById must never be reached when the policy denies");
      },
    },
    eventsHandler: { publish: () => { throw new Error("no event when the policy denies"); } },
    RoleEvents: { DELETED: "IAM_ROLE_DELETED" },
    makeEvent: (e) => e,
    assertCanAccessRole: async (actor, role) => { seen.push([actor.userId, role.roleId]); return false; },
    enforcePolicy,
    handleServiceError: (error) => { throw error; },
    BusinessRuleError,
  });

  await assert.rejects(
    () => deleteRole({ roleId: "r3", actor: { userId: "a1" }, reason: "cleanup" }),
    (error) => error instanceof AuthorizationError && error.message === "You may not access this role."
  );
  assert.deepEqual(seen, [["a1", "r3"]]);
});

test("the IAM use-case barrels inject enforcePolicy wherever they inject the policy", () => {
  for (const [dir, S] of [["roles", "Role"], ["users", "User"]]) {
    const src = fs.readFileSync(
      path.join(__dirname, "..", "templates", "presets", "iam", "overrides", dir, "use-cases", "index.js"),
      "utf8"
    );
    assert.match(src, /const \{[^}]*\benforcePolicy,[^}]*\} = require\("\.\.\/\.\.\/\.\.\/core"\)/, dir);
    assert.match(src, new RegExp(`const baseDeps = \\{[^}]*assertCanAccess${S},\\n  enforcePolicy,`), dir);
    assert.match(src, new RegExp(`find${S} = require\\("\\./find${S}"\\)\\(\\{ ${S.toLowerCase()}Repository, assertCanAccess${S}, enforcePolicy, handleServiceError \\}\\)`), dir);
  }
});
