// The selected project is data only. The importer receives a new tree of
// public declarations, never the original path, project JS, values or config.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const { hashContent, versionAtLeast } = require("../utils/state");
const { staticNodeSpec, publicDefinition, safeText } = require("./source-inspector");
const { normalizeEntityName } = require("../templates/core/utils/inflection");

const fail = (message) => {
  throw new UserError(message);
};
const unsupported = () =>
  fail(
    "Only public module declarations with standard actions, simple fields and optional statuses are supported. Review custom settings manually.",
  );
const custom = () =>
  fail(
    "Custom or missing authored code cannot be transferred automatically. Review policies, actor settings and handlers manually.",
  );
const notSource = () =>
  fail("Choose a separate, standalone Node.js project with its generated module declarations and state file.");
const bounded = () =>
  fail("Choose a smaller project. Imports support up to 32 modules and 256 KiB per declaration.");
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const only = (v, keys) => object(v) && Object.keys(v).every((k) => keys.includes(k));
const name = (v) =>
  typeof v === "string" && /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(v) && !Object.hasOwn(Object.prototype, v);
const labels = (v) => Array.isArray(v) && v.length <= 64 && new Set(v).size === v.length && v.every(name);
const reserved = /^(auth|iam|roles?|users?|sessions?|tests|docs)$/i;
const operations = ["find", "list", "create", "update", "archive", "restore", "delete", "changeStatus"];
const types = [
  "string",
  "text",
  "email",
  "number",
  "integer",
  "boolean",
  "date",
  "dateOnly",
  "timeOnly",
  "timestamp",
  "duration",
  "url",
  "country",
  "phone",
  "address",
  "uuid",
  "ulid",
  "bigInteger",
  "currency",
  "json",
  "ref",
];
const inTree = (base, dir) => {
  const part = path.relative(base, dir);
  return part !== ".." && !part.startsWith(".." + path.sep) && !path.isAbsolute(part);
};

function parse(text) {
  // JSON.parse resolves duplicate keys silently. Compare the number of
  // member names in valid JSON to the retained keys, including escaped names.
  let count = 0,
    value;
  try {
    value = JSON.parse(text, (key, item) => {
      if (object(item)) count += Object.keys(item).length;
      return item;
    });
  } catch {
    unsupported();
  }
  if (!object(value) || (text.match(/"(?:\\.|[^"\\])*"\s*:/g) || []).length !== count) unsupported();
  return value;
}

function declaration(text, key) {
  const raw = staticNodeSpec(text);
  if (!raw) fail("Use static module.exports JSON declarations. Source code is never run.");
  const spec = parse(raw.json);
  const [base, child] = key.split("/");
  if (
    !only(spec, [
      "name",
      "domain",
      "basePath",
      "description",
      "fields",
      "actions",
      "statuses",
      "initialStatus",
      "transitions",
    ]) ||
    !name(base) ||
    (child && !name(child)) ||
    reserved.test(base) ||
    reserved.test(child) ||
    spec.name !== (child || base) ||
    spec.domain !== (child ? base : undefined) ||
    !object(spec.fields) ||
    !Object.keys(spec.fields).length ||
    Object.keys(spec.fields).length > 128 ||
    !labels(spec.actions) ||
    !spec.actions.length ||
    spec.actions.some((v) => !operations.includes(v))
  )
    unsupported();
  let parent;
  try {
    if (spec.basePath !== normalizeEntityName(spec.name).kebabPlural) unsupported();
    if (child) parent = normalizeEntityName(base).camelSingular;
  } catch {
    unsupported();
  }
  if (spec.statuses !== undefined) {
    if (
      !labels(spec.statuses) ||
      !spec.statuses.includes(spec.initialStatus) ||
      !only(spec.transitions, spec.statuses) ||
      spec.statuses.some(
        (status) =>
          !Object.hasOwn(spec.transitions, status) ||
          !labels(spec.transitions[status]) ||
          spec.transitions[status].some((to) => !spec.statuses.includes(to)),
      )
    )
      unsupported();
  } else if (
    spec.initialStatus !== undefined ||
    spec.transitions !== undefined ||
    spec.actions.includes("changeStatus")
  )
    unsupported();
  if (parent && !spec.fields[parent]?.parent) unsupported();
  for (const [field, f] of Object.entries(spec.fields)) {
    if (
      !name(field) ||
      !only(f, ["type", "required", "index", "array", "example", "parent", "to"]) ||
      !types.includes(f.type) ||
      ["required", "index", "array", "parent"].some((k) => Object.hasOwn(f, k) && f[k] !== true) ||
      (f.type === "ref" ? !name(f.to) : f.to !== undefined) ||
      (f.parent && (field !== parent || f.type !== "string" || !f.required || f.array))
    )
      unsupported();
    delete f.example;
  }
  delete spec.description;
  const body = "module.exports = " + JSON.stringify(spec) + ";\n";
  if (!publicDefinition("module.spec.js", body)) unsupported();
  return { spec, body };
}

function scan(root) {
  const stamp = createHash("sha256"),
    modules = new Map(),
    found = new Set();
  let remaining = 8 * 1024 * 1024,
    entries = 4096;
  function item(rel, dir = false) {
    const file = path.join(root, rel);
    const stat = fs.lstatSync(file, { bigint: true });
    if (fs.realpathSync(file) !== file || (dir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n))
      notSource();
    stamp.update(JSON.stringify([rel, String(stat.dev), String(stat.ino)]));
    if (dir) return file;
    const len = Number(stat.size);
    if (len > 256 * 1024 || (remaining -= len) < 0) bounded();
    const handle = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const current = fs.fstatSync(handle, { bigint: true });
      if (current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size) notSource();
      const data = Buffer.alloc(len + 1);
      if (fs.readSync(handle, data, 0, data.length, 0) !== len) notSource();
      stamp.update(data);
      return new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, len));
    } finally {
      fs.closeSync(handle);
    }
  }
  item("", true);
  item(".kimepop", true);
  if (
    path.basename(path.dirname(root)) === "services" ||
    [
      "kimepop.json",
      "services.json",
      "project.kimepop.json",
      ".kimepop/consumer-permissions.json",
      ".kimepop/extensions.lock.json",
    ].some((k) => fs.lstatSync(path.join(root, k), { throwIfNoEntry: false }))
  )
    notSource();
  const pkg = parse(item("package.json"));
  if (
    typeof pkg.name !== "string" ||
    !/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(pkg.name) ||
    !safeText({ data: Buffer.from(pkg.name) }) ||
    pkg.type !== "commonjs" ||
    !only(pkg.kimepop, ["database"]) ||
    !["sqlite", "mysql", "postgres", "mongodb"].includes(pkg.kimepop.database)
  )
    notSource();
  const { authored, kimepopVersion } = parse(item(".kimepop/state.json"));
  if (
    !object(authored) ||
    !/^3\.\d{1,3}\.\d{1,3}$/.test(kimepopVersion) ||
    !versionAtLeast(kimepopVersion, "3.1.0")
  )
    notSource();
  function authoredFile(rel) {
    const code = item(rel);
    if (authored[rel] !== hashContent(code)) custom();
    found.add(rel);
    return code;
  }
  const config = authoredFile("kimepop.config.js").replace(/\/\*[\s\S]*?\*\//g, "");
  if (!/^\s*module\.exports\s*=\s*\{\s*actor\s*:\s*\{\s*\}\s*,?\s*\}\s*;\s*$/.test(config)) custom();
  for (const rel of ["src/app.js", "src/index.js", "src/middleware/authenticate.js"]) authoredFile(rel);
  function walk(dir, depth) {
    if (depth > 7) bounded();
    const handle = fs.opendirSync(item(dir, true)),
      children = [];
    try {
      for (let entry; (entry = handle.readSync()); ) {
        if (--entries < 0) bounded();
        children.push(entry);
      }
    } finally {
      handle.closeSync();
    }
    for (const entry of children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const rel = dir + "/" + entry.name;
      if (entry.isDirectory()) {
        walk(rel, depth + 1);
      } else if (!entry.isFile()) notSource();
      else if (rel.endsWith(".spec.js")) {
        const match = /^src\/modules\/([^/]+(?:\/[^/]+)?)\/([^/]+)\.spec\.js$/.exec(rel);
        if (!match || path.posix.basename(match[1]) !== match[2]) unsupported();
        if (modules.size >= 32) bounded();
        modules.set(match[1], declaration(item(rel), match[1]));
      } else if (!/\/(?:docs|tests|_generated)\//.test(rel) && /\.(?:[mc]?[jt]s|json)$/i.test(rel))
        authoredFile(rel);
    }
  }
  walk("src/modules", 0);
  if (!modules.size) fail("This source has no public modules to import.");
  // Authored fingerprints catch edits to ordinary generated hooks. They are
  // never trusted to make a field public or authorize executing any code.
  for (const rel of Object.keys(authored)) {
    if (
      rel.startsWith("src/modules/") &&
      !/\/(?:docs|tests|_generated)\//.test(rel) &&
      rel.endsWith(".js") &&
      !found.has(rel)
    )
      custom();
  }
  for (const [key, { spec }] of modules) {
    const base = key.split("/")[0];
    if (!modules.has(base) || !found.has("src/modules/" + key + "/index.js")) custom();
    if (Object.values(spec.fields).some((field) => field.to && !modules.has(field.to)))
      fail("Keep each relationship inside the selected Node.js service.");
  }
  return { source: pkg.name, version: kimepopVersion, modules, hash: stamp.digest("hex") };
}

module.exports = function nodeImport(folder, root, design) {
  let source, previous;
  try {
    source = fs.realpathSync(folder);
    if (!fs.lstatSync(path.resolve(folder)).isDirectory() || inTree(root, source) || inTree(source, root))
      notSource();
    previous = scan(source);
  } catch (error) {
    if (error instanceof UserError) throw error;
    notSource();
  }
  const modules = [...previous.modules.keys()].sort();
  if (design.modules.some(({ name }) => modules.some((key) => key.toLowerCase() === name.toLowerCase())))
    fail("A module already exists in the Go project. Import only new modules with distinct names.");
  function check(destination) {
    if (destination && inTree(source, fs.realpathSync(destination)))
      fail("Choose a copy folder outside the Node.js source.");
    try {
      if (scan(source).hash === previous.hash) return;
    } catch {
      /* The previous, reviewed source is no longer available. */
    }
    fail("The Node.js source changed or is no longer available. Choose the folder and review again.");
  }
  return {
    summary: { source: previous.source, modules },
    check,
    prepare(tmp) {
      const dir = fs.mkdtempSync(path.join(tmp, "declarations-"));
      fs.mkdirSync(path.join(dir, ".kimepop"));
      fs.writeFileSync(
        path.join(dir, ".kimepop/state.json"),
        JSON.stringify({ kimepopVersion: previous.version }),
      );
      for (const [key, { body }] of previous.modules) {
        const target = path.join(dir, "src/modules", key);
        fs.mkdirSync(target, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(target, path.basename(key) + ".spec.js"), body, { mode: 0o600 });
      }
      return dir;
    },
    verify(staged, prior) {
      const mismatch = () =>
        fail(
          "Go cannot preserve every declaration in this project. Review the module specifications manually.",
        );
      if (staged.size !== prior.size + modules.length) mismatch();
      for (const [name, { spec }] of prior) if (!same(staged.get(name)?.spec, spec)) mismatch();
      for (const [key, { spec }] of previous.modules) {
        const actual = staged.get(key)?.spec;
        if (!actual || !same(Object.keys(spec.fields).sort(), Object.keys(actual.fields).sort())) mismatch();
        for (const k of ["name", "basePath", "domain", "statuses", "initialStatus", "transitions", "actions"])
          if (!same(spec[k], actual[k])) mismatch();
        for (const [name, field] of Object.entries(spec.fields)) {
          const expected = field.parent ? { ...field, type: "ref", to: key.split("/")[0] } : field;
          if (!same(actual.fields[name], expected)) mismatch();
        }
      }
    },
  };
};
