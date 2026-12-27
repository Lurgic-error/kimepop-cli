const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");

const { normalizeSpec } = require("../utils/spec");
const { generatePermissionRegistry } = require("../generators/permissionRegistry");

const SPECS = [
  normalizeSpec({ name: "asset", fields: {}, actions: ["find", "list", "create"] }),
  normalizeSpec({ name: "invoice", fields: {}, actions: ["find", "list"] }),
];

// Loads the generated source as an ordinary CommonJS module in THIS realm
// (not vm.runInNewContext's own realm) so array/object values compare
// correctly against plain literals below — a cross-realm Array from a vm
// sandbox fails Node's deepEqual even when every element matches, since
// v22+ treats "same structure, different realm" as not equal.
function load(source) {
  const module = { exports: {} };
  new Function("module", "exports", source)(module, module.exports);
  return module.exports;
}

test("every module's permissions are listed, sorted and de-duplicated", () => {
  const out = load(generatePermissionRegistry(SPECS));

  assert.deepEqual(out.ALL_PERMISSIONS, [
    "asset:create",
    "asset:read",
    "invoice:read",
  ]);
  assert.deepEqual(out.PERMISSIONS_BY_MODULE.asset, ["asset:create", "asset:read"]);
  assert.deepEqual(out.PERMISSIONS_BY_MODULE.invoice, ["invoice:read"]);
});

test("the registry is deterministic and dependency-free", () => {
  const source = generatePermissionRegistry(SPECS);
  assert.equal(source, generatePermissionRegistry(SPECS));
  assert.doesNotMatch(source, /require\(/);
  assert.doesNotThrow(() => new vm.Script(source));
});

test("an empty project yields an empty registry rather than failing", () => {
  const out = load(generatePermissionRegistry([]));
  assert.deepEqual(out.ALL_PERMISSIONS, []);
  assert.deepEqual(out.PERMISSIONS_BY_MODULE, {});
});
