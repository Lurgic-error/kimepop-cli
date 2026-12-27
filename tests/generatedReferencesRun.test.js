const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const createProject = require("../commands/createProject");
const addModule = require("../commands/addModule");
const addSubModule = require("../commands/addSubModule");
const generateCommand = require("../commands/generateCommand");

/**
 * Runs the `tests/_generated/references.test.js` a real project actually gets.
 *
 * Every other test of that generator only parses the emitted source
 * (`new vm.Script(...)`), which cannot tell a passing derived test from one
 * that fails for every legitimate spec — and a developer cannot fix it,
 * because the file is derived. So this suite generates a project, then
 * executes the emitted tests against the module's own derived files through a
 * small jest shim (the generator has no jest, and needs none: the emitted
 * tests use a bounded set of globals and matchers).
 */

/* ---------- jest shim ---------- */

/** jest's `toEqual`: deep, but a key whose value is undefined counts as absent. */
function equals(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((value, index) => equals(value, b[index]));
  }
  const keys = (value) => Object.keys(value).filter((key) => value[key] !== undefined);
  const ka = keys(a).sort();
  const kb = keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && equals(a[k], b[k]));
}

/** jest's `toMatchObject`, for the plain data the derived tests compare. */
function matches(received, expected) {
  if (expected === null || typeof expected !== "object") return equals(received, expected);
  if (received === null || typeof received !== "object") return false;
  return Object.entries(expected).every(([key, value]) => matches(received[key], value));
}

const show = (value) => {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

function matchers(received, isNot) {
  const check = (pass, message) => {
    if (pass === !isNot) return;
    throw new assert.AssertionError({ message: `${message}${isNot ? " (negated)" : ""}` });
  };
  return {
    toBe: (expected) => check(Object.is(received, expected), `expected ${show(received)} to be ${show(expected)}`),
    toEqual: (expected) => check(equals(received, expected), `expected ${show(received)} to equal ${show(expected)}`),
    toMatchObject: (expected) => check(matches(received, expected), `expected ${show(received)} to match ${show(expected)}`),
    toBeNull: () => check(received === null, `expected ${show(received)} to be null`),
    toBeUndefined: () => check(received === undefined, `expected ${show(received)} to be undefined`),
    toBeDefined: () => check(received !== undefined, `expected ${show(received)} to be defined`),
    toHaveLength: (n) => check(received != null && received.length === n, `expected length ${received == null ? "?" : received.length} to be ${n}`),
    toHaveProperty: (key) => check(received != null && Object.prototype.hasOwnProperty.call(received, key), `expected ${show(received)} to have property ${key}`),
    toContain: (value) => check(Array.isArray(received) ? received.includes(value) : String(received).includes(value), `expected ${show(received)} to contain ${show(value)}`),
    toBeGreaterThanOrEqual: (n) => check(received >= n, `expected ${show(received)} to be >= ${n}`),
    toBeLessThanOrEqual: (n) => check(received <= n, `expected ${show(received)} to be <= ${n}`),
    toThrow: (expected) => {
      let thrown = null;
      try {
        received();
      } catch (error) {
        thrown = error;
      }
      check(Boolean(thrown) && (!expected || String(thrown.message).includes(expected)), `expected a throw matching ${show(expected)}, got ${thrown ? thrown.message : "none"}`);
    },
  };
}

/** `expect`, with `.not`, `.resolves` and `.rejects` (each of which also has `.not`). */
function expect(received) {
  const api = matchers(received, false);
  api.not = matchers(received, true);

  const settle = async () => {
    try {
      return { value: await (typeof received === "function" ? received() : received), error: null };
    } catch (error) {
      return { value: undefined, error };
    }
  };

  const deferred = (wantRejection, isNot) => {
    const handler = {};
    for (const name of Object.keys(matchers(null, false))) {
      handler[name] = async (...args) => {
        const { value, error } = await settle();
        if (!wantRejection) {
          if (error) throw error;
          return matchers(value, isNot)[name](...args);
        }
        if (!error) {
          throw new assert.AssertionError({ message: "expected a rejection, got a resolution" });
        }
        return name === "toThrow"
          ? matchers(() => {
              throw error;
            }, isNot)[name](...args)
          : matchers(error, isNot)[name](...args);
      };
    }
    return handler;
  };

  api.resolves = deferred(false, false);
  api.resolves.not = deferred(false, true);
  api.rejects = deferred(true, false);
  api.rejects.not = deferred(true, true);
  return api;
}

/** `%s` substitution, as jest's `describe.each` does it for the tables emitted here. */
function formatName(name, args) {
  let index = 0;
  return String(name).replace(/%[sdiop#]/g, () => {
    const value = args[index++];
    return typeof value === "string" ? value : show(value);
  });
}

function makeSuite() {
  const root = { name: "", children: [], tests: [] };
  let current = root;

  function describe(name, fn) {
    const node = { name: String(name), children: [], tests: [] };
    current.children.push(node);
    const previous = current;
    current = node;
    try {
      fn();
    } finally {
      current = previous;
    }
  }
  describe.each = (table) => (name, fn) => {
    assert.ok(Array.isArray(table) && table.length, `describe.each was given an empty table for ${name}`);
    for (const row of table) {
      const args = Array.isArray(row) ? row : [row];
      describe(formatName(name, args), () => fn(...args));
    }
  };

  function it(name, fn) {
    current.tests.push({ name: String(name), fn });
  }
  it.skip = (name) => current.tests.push({ name: String(name), fn: null, skipped: true });
  it.each = (table) => (name, fn) => {
    for (const row of table) {
      const args = Array.isArray(row) ? row : [row];
      it(formatName(name, args), () => fn(...args));
    }
  };

  return { describe, it, root };
}

/**
 * Drops every module cached from under `root`, so a re-run after a
 * regeneration reads the files as they are now rather than as they were.
 */
function forgetUnder(root) {
  for (const id of Object.keys(require.cache)) {
    if (id.startsWith(root + path.sep)) delete require.cache[id];
  }
}

/** Requires `file` with the shim's globals in place and runs every case it declares. */
async function runEmitted(file, projectRoot = path.dirname(file)) {
  const { describe, it, root } = makeSuite();
  const globals = { describe, it, test: it, expect, beforeEach: () => {}, afterEach: () => {} };
  const saved = new Map();
  for (const [key, value] of Object.entries(globals)) {
    saved.set(key, { had: key in globalThis, value: globalThis[key] });
    globalThis[key] = value;
  }
  const failures = [];
  const ran = [];
  const skipped = [];
  const walk = async (node, prefix) => {
    const where = prefix ? `${prefix} › ${node.name}` : node.name;
    for (const entry of node.tests) {
      if (entry.skipped) {
        skipped.push(`${where} › ${entry.name}`);
        continue;
      }
      ran.push(`${where} › ${entry.name}`);
      try {
        await entry.fn();
      } catch (error) {
        failures.push(`${where} › ${entry.name}: ${error.message}`);
      }
    }
    for (const child of node.children) await walk(child, where);
  };

  try {
    // The globals stay installed for the run too: the bodies are deferred,
    // and they call `expect` when they run, not when they are declared.
    await withGeneratedRuntime(async () => {
      forgetUnder(projectRoot);
      require(file);
      await walk(root, "");
    });
  } finally {
    for (const [key, { had, value }] of saved) {
      if (had) globalThis[key] = value;
      else delete globalThis[key];
    }
  }
  return { failures, ran, skipped };
}

/**
 * Makes a generated project's runtime requirable from this repository:
 * express and jsonwebtoken resolve to this package's devDependencies, and
 * mongoose and pino — runtime dependencies of a generated project that the
 * generator itself must never install — are replaced by inert stubs. Same
 * shape as tests/e2e.test.js's helper, which loads generated code the same way.
 */
function withGeneratedRuntime(fn) {
  const Module = require("node:module");
  const resolved = {
    express: require.resolve("express"),
    jsonwebtoken: require.resolve("jsonwebtoken"),
  };
  function FakeSchema(definition, options) {
    this.obj = definition;
    this.options = options;
  }
  for (const method of ["index", "pre", "post", "plugin", "set"]) {
    FakeSchema.prototype[method] = function () {
      return this;
    };
  }
  FakeSchema.Types = { Mixed: "Mixed", ObjectId: "ObjectId" };
  const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
  const stubs = {
    "kimepop-stub:mongoose": {
      Schema: FakeSchema,
      Types: FakeSchema.Types,
      model: (name) => ({ modelName: name }),
      models: {},
      connection: {},
      startSession: async () => ({ endSession: async () => {} }),
    },
    "kimepop-stub:pino": Object.assign(() => logger, { stdSerializers: {} }),
  };
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (resolved[request]) return resolved[request];
    if (request === "mongoose" || request === "pino") return `kimepop-stub:${request}`;
    return original.call(this, request, ...rest);
  };
  for (const [id, exports] of Object.entries(stubs)) {
    require.cache[id] = { id, filename: id, loaded: true, exports };
  }
  try {
    return fn();
  } finally {
    Module._resolveFilename = original;
    for (const id of Object.keys(stubs)) delete require.cache[id];
  }
}

/* ---------- the project under test ---------- */

async function inScratch(dir, fn) {
  const cwd = process.cwd();
  const log = console.log;
  process.chdir(dir);
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
    process.chdir(cwd);
  }
}

/**
 * A project holding the three shapes a parse-only test cannot see:
 *
 *  - `task.milestone` is a `within` ref declared BEFORE its partner `project`;
 *  - `task.milestone` and `task.phase` share the one partner `project`;
 *  - `project.client` is `mode: "sync"` against a `client` whose actions
 *    publish no event a copy could follow (no update, no changeStatus, no
 *    custom action).
 */
async function buildProject(root) {
  const modulesDir = path.join(root, "src", "modules");
  const writeSpec = (modulePath, spec) => {
    const dir = path.join(modulesDir, ...modulePath.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${spec.name}.spec.js`),
      `module.exports = ${JSON.stringify(spec, null, 2)};\n`
    );
  };

  await inScratch(root, () => addModule("client", { fields: "name:string!" }));
  writeSpec("client", {
    name: "client",
    // No update, no changeStatus, no custom action: nothing a copy can follow.
    actions: ["create", "find", "list"],
    fields: { name: "string!" },
  });

  await inScratch(root, () =>
    addModule("project", {
      fields: "title:string!,client:ref(client)!",
      statuses: "draft,active,closed,archived",
    })
  );
  writeSpec("project", {
    name: "project",
    statuses: ["draft", "active", "closed", "archived"],
    fields: {
      title: "string!",
      client: {
        type: "ref",
        to: "client",
        required: true,
        copy: { clientName: "name" },
        mode: "sync",
      },
    },
  });

  await inScratch(root, () => addSubModule("project", "milestone", { fields: "title:string!" }));
  await inScratch(root, () => addSubModule("project", "phase", { fields: "title:string!" }));

  await inScratch(root, () => addModule("task", { fields: "title:string!" }));
  writeSpec("task", {
    name: "task",
    fields: {
      title: "string!",
      // Declared before its partner on purpose.
      milestone: { type: "ref", to: "project/milestone", within: "project" },
      phase: { type: "ref", to: "project/phase", within: "project" },
      project: { type: "ref", to: "project", required: true, status: ["active"] },
    },
  });

  await inScratch(root, () => generateCommand(undefined, {}));
  return modulesDir;
}

const MODULES = ["client", "project", "project/milestone", "project/phase", "task"];

test("every module's emitted references test passes against its own derived files", async (t) => {
  // Real path throughout: node keys require.cache by the resolved filename,
  // and on macOS the scratch directory is reached through a symlink — so a
  // cache purge keyed on the unresolved path would quietly match nothing and
  // a re-run after regenerating would read the old files.
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-refrun-")));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  await inScratch(scratch, () => createProject("demo"));
  const root = path.join(scratch, "demo");
  const modulesDir = await buildProject(root);

  const failures = [];
  const results = new Map();
  for (const modulePath of MODULES) {
    const file = path.join(modulesDir, ...modulePath.split("/"), "tests", "_generated", "references.test.js");
    assert.ok(fs.existsSync(file), `${modulePath} has no derived references test`);
    const result = await runEmitted(file, root);
    assert.ok(result.ran.length > 0, `${modulePath}'s references test declared no cases`);
    results.set(modulePath, result);
    failures.push(...result.failures.map((line) => `${modulePath}: ${line}`));
  }
  assert.deepEqual(failures, [], `\n  ${failures.join("\n  ")}\n`);

  // The three shapes really were exercised, rather than emitted away.
  const task = results.get("task").ran.join("\n");
  assert.match(task, /project › refuses an id no record carries/);
  assert.match(task, /milestone within › re-checks it when an update moves only the partner/);
  assert.match(task, /phase within › re-checks it when an update moves only the partner/);

  // `client` publishes no event a copy could follow, so `project.client`'s
  // sync degrades to a snapshot: the cases are skipped, not failed.
  const project = results.get("project");
  assert.ok(
    project.skipped.some((name) => /copy sync › client › rewrites only the copied fields/.test(name)),
    `expected the copy-sync cases to be skipped, ran:\n${project.ran.join("\n")}`
  );

  // Give the target an update, and the same derived test drives the sync.
  fs.writeFileSync(
    path.join(modulesDir, "client", "client.spec.js"),
    `module.exports = ${JSON.stringify(
      { name: "client", actions: ["create", "find", "list", "update"], fields: { name: "string!" } },
      null,
      2
    )};\n`
  );
  await inScratch(root, () => generateCommand(undefined, {}));

  const synced = await runEmitted(
    path.join(modulesDir, "project", "tests", "_generated", "references.test.js"),
    root
  );
  assert.deepEqual(synced.failures, [], `\n  ${synced.failures.join("\n  ")}\n`);
  assert.deepEqual(synced.skipped, []);
  assert.match(
    synced.ran.join("\n"),
    /copy sync › client › publishes COPIES_SYNCED once, with the rows it touched/
  );
});
