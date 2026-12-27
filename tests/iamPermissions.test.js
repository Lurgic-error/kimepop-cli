const test = require("node:test");
const assert = require("node:assert/strict");

const {
  resolvePermissions,
  expandPermissions,
} = require("../templates/core/iam/permissionResolver");
const { hasPermission } = require("../templates/core/utils/authorize");
const iamBarrel = require("../templates/core/iam");

const CATALOGUE = {
  administrator: ["*"],
  clerk: ["asset:read", "asset:create"],
  auditor: ["asset:read", "invoice:read"],
};

test("a user's roles are unioned", () => {
  assert.deepEqual(
    resolvePermissions({ roles: ["clerk", "auditor"], roleCatalogue: CATALOGUE }),
    ["asset:create", "asset:read", "invoice:read"]
  );
});

test("direct grants are merged with role grants and de-duplicated", () => {
  assert.deepEqual(
    resolvePermissions({
      roles: ["clerk"],
      directPermissions: ["asset:read", "report:export"],
      roleCatalogue: CATALOGUE,
    }),
    ["asset:create", "asset:read", "report:export"]
  );
});

test("an unknown role contributes nothing and does not throw", () => {
  assert.deepEqual(
    resolvePermissions({ roles: ["nonexistent"], roleCatalogue: CATALOGUE }),
    []
  );
});

test("a user with no roles and no grants resolves to nothing", () => {
  assert.deepEqual(resolvePermissions({}), []);
  assert.deepEqual(resolvePermissions({ roles: [], directPermissions: [] }), []);
});

test("the result is stable so it can be compared and cached", () => {
  const a = resolvePermissions({ roles: ["auditor", "clerk"], roleCatalogue: CATALOGUE });
  const b = resolvePermissions({ roles: ["clerk", "auditor"], roleCatalogue: CATALOGUE });
  assert.deepEqual(a, b, "role order must not change the result");
});

test("resolution feeds authorize's matcher rather than reimplementing it", () => {
  const resolved = resolvePermissions({ roles: ["administrator"], roleCatalogue: CATALOGUE });
  assert.deepEqual(resolved, ["*"]);
  // The wildcard is interpreted by authorize, not expanded here.
  assert.equal(hasPermission(resolved, "anything:at:all"), true);
});

test("malformed catalogue entries are ignored, not trusted", () => {
  const bad = { clerk: "asset:read", other: null, third: [1, 2, {}] };
  assert.deepEqual(
    resolvePermissions({ roles: ["clerk", "other", "third"], roleCatalogue: bad }),
    [],
    "only arrays of strings count as grants"
  );
});

test("expandPermissions resolves a resource wildcard against a catalogue", () => {
  const known = ["asset:read", "asset:create", "invoice:read"];
  assert.deepEqual(expandPermissions(["asset:*"], known), ["asset:create", "asset:read"]);
  assert.deepEqual(expandPermissions(["*"], known), [...known].sort());
  assert.deepEqual(expandPermissions(["invoice:read"], known), ["invoice:read"]);
});

test("a null roleCatalogue is treated as empty and does not throw", () => {
  assert.deepEqual(
    resolvePermissions({ roles: ["administrator"], roleCatalogue: null }),
    []
  );
});

test("a non-object roleCatalogue (string, number, array) is treated as empty", () => {
  assert.deepEqual(
    resolvePermissions({ roles: ["administrator"], roleCatalogue: "not an object" }),
    []
  );
  assert.deepEqual(
    resolvePermissions({ roles: ["administrator"], roleCatalogue: 42 }),
    []
  );
  assert.deepEqual(
    resolvePermissions({ roles: ["administrator"], roleCatalogue: ["array"] }),
    []
  );
});

test("a null roles list is treated as empty", () => {
  assert.deepEqual(
    resolvePermissions({ roles: null, roleCatalogue: CATALOGUE }),
    []
  );
});

test("a non-array roles list is treated as empty", () => {
  assert.deepEqual(
    resolvePermissions({ roles: "not an array", roleCatalogue: CATALOGUE }),
    []
  );
  assert.deepEqual(
    resolvePermissions({ roles: 42, roleCatalogue: CATALOGUE }),
    []
  );
});

test("a null directPermissions is treated as empty", () => {
  assert.deepEqual(
    resolvePermissions({
      roles: ["clerk"],
      directPermissions: null,
      roleCatalogue: CATALOGUE,
    }),
    ["asset:create", "asset:read"]
  );
});

test("a non-array directPermissions is treated as empty", () => {
  assert.deepEqual(
    resolvePermissions({
      roles: ["clerk"],
      directPermissions: "not an array",
      roleCatalogue: CATALOGUE,
    }),
    ["asset:create", "asset:read"]
  );
});

test("the iam barrel exports exactly the intended public surface", () => {
  const expected = [
    "hashPassword",
    "verifyPassword",
    "MIN_PASSWORD_LENGTH",
    "signAccessToken",
    "verifyAccessToken",
    "mintRefreshToken",
    "hashRefreshToken",
    "refreshTokenMatches",
    "ACCESS_TOKEN_TTL",
    "REFRESH_TOKEN_TTL_DAYS",
    "resolvePermissions",
    "expandPermissions",
  ];
  const actual = Object.keys(iamBarrel).sort();
  assert.deepEqual(
    actual,
    expected.sort(),
    "barrel must export only the curated list"
  );
  assert.equal(
    iamBarrel.isPowerOfTwo,
    undefined,
    "internal helpers like isPowerOfTwo must not be re-exported"
  );
});
