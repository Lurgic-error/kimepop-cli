// A manifest workspace has a different ownership model from services.json.
// Only the operator can select the manifest, target, executable and settings.
// Folder-picker sessions can inspect the layout but cannot grant execution.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, X509Certificate } = require("node:crypto");
const { createSecureContext } = require("node:tls");
const { UserError } = require("../utils/project");
const { exact } = require("./enterprise-tenant-profile");
const { readComparisonJSON } = require("./web/api-diff.mjs");
const { digest } = require("./settings");

const allowedName = (value) => typeof value === "string" && /^[A-Za-z][a-zA-Z0-9-]*$/.test(value);
const fail = (
  message = "Check the private workspace profile, selected source folder and local file permissions.",
) => {
  throw new UserError(message);
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const exists = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const inside = (file, dir) => file === dir || file.startsWith(dir + path.sep);
const overlap = (a, b) => inside(a, b) || inside(b, a);
const canonical = (file) =>
  typeof file === "string" &&
  path.isAbsolute(file) &&
  path.resolve(file) === file &&
  !/[\x00-\x1f]/.test(file);
const decode = (data) => readComparisonJSON(new TextDecoder("utf8", { fatal: true }).decode(data));

function directory(file, privateDir = false) {
  if (!canonical(file) || file === path.parse(file).root || fs.realpathSync(file) !== file) fail();
  const stat = fs.lstatSync(file);
  if (
    !stat.isDirectory() ||
    typeof process.getuid !== "function" ||
    stat.uid !== process.getuid() ||
    stat.mode & (privateDir ? 0o077 : 0o022)
  )
    fail();
  return [stat.dev, stat.ino];
}

function regular(file, limit = 16 << 20, privateFile = false) {
  if (!canonical(file) || fs.realpathSync(file) !== file) fail();
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.nlink !== 1 || before.size > limit) fail();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.ino !== before.ino ||
      stat.dev !== before.dev ||
      stat.uid !== process.getuid() ||
      stat.size > limit ||
      stat.mode & (privateFile ? 0o077 : 0o022)
    )
      fail();
    const bytes = fs.readFileSync(fd);
    if (bytes.length !== stat.size) fail();
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function cli(root, source) {
  const name = process.env.KIMEPOP_GO || "kimepop-go";
  if (!canonical(name) && name !== "kimepop-go") fail("Choose the absolute path to an installed Go CLI.");
  const candidates = path.isAbsolute(name)
    ? [name]
    : (process.env.PATH || "")
        .split(path.delimiter)
        .filter(path.isAbsolute)
        .map((dir) => path.join(dir, name));
  const target = candidates.find((f) => fs.existsSync(f));
  if (!target) fail("Install the matching Go CLI outside this workspace.");
  const file = fs.realpathSync(target),
    stat = fs.statSync(file, { bigint: true });
  if (
    inside(file, root) ||
    inside(file, source) ||
    !stat.isFile() ||
    stat.mode & 0o022n ||
    ![0n, BigInt(process.getuid())].includes(stat.uid)
  )
    fail();
  fs.accessSync(file, fs.constants.X_OK);
  return { file, identity: [stat.dev, stat.ino, stat.ctimeNs, stat.size].map(String) };
}

// Read each file once into the digest and the optional private build copy.
function inventory(root, copy) {
  if (
    copy &&
    (!canonical(copy) || overlap(root, copy) || fs.realpathSync(path.dirname(copy)) !== path.dirname(copy))
  )
    fail("Keep temporary builds outside the generated workspace.");
  const charge = require("./source-budget")(),
    hashes = new Map(),
    data = new Map();
  function walk(relative) {
    const dir = path.join(root, relative);
    directory(dir);
    if (copy) fs.mkdirSync(path.join(copy, relative), { mode: 0o700 });
    for (const name of fs.readdirSync(dir).sort()) {
      const rel = relative ? relative + "/" + name : name,
        file = path.join(root, rel);
      if (/[\x00-\x1f\\]/.test(name)) fail();
      const stat = fs.lstatSync(file);
      charge(stat.isDirectory() ? 0 : stat.size, rel);
      if (stat.isDirectory()) {
        walk(rel);
        continue;
      }
      if (!stat.isFile() || stat.nlink !== 1) fail("Keep links and special files outside this workspace.");
      const bytes = regular(file);
      hashes.set(rel, hash(bytes));
      if (
        ["release.json", "go.work", "registry.json"].includes(rel) ||
        /^services\/[^/]+\/service\.json$/.test(rel)
      )
        data.set(rel, bytes);
      if (copy)
        fs.writeFileSync(path.join(copy, rel), bytes, {
          flag: "wx",
          mode: stat.mode & 0o100 ? 0o700 : 0o600,
        });
    }
  }
  walk("");
  const release = decode(data.get("release.json")),
    registry = decode(data.get("registry.json"));
  const owned = (file) => {
    if (!hashes.has(file) || release.files?.[file] !== hashes.get(file))
      fail("Check the generated workspace baseline and service ownership before continuing.");
  };
  owned("registry.json");
  owned("go.work");
  const names = fs.readdirSync(path.join(root, "services")).sort();
  if (!names.length || !exact(registry, names)) fail();
  const modules = new Map(),
    tracked = new Map(),
    members = new Map();
  for (const file of hashes.keys()) {
    const match = /^services\/([^/]+)\/internal\/modules\/(.+)\/[^/]+\.spec\.json$/.exec(file);
    if (match && hashes.has(path.posix.join(path.posix.dirname(file), "module_gen.go"))) {
      if (!modules.has(match[1])) modules.set(match[1], new Set());
      modules.get(match[1]).add(match[2]);
      if (Object.hasOwn(release.files, file)) tracked.set(match[1], (tracked.get(match[1]) || 0) + 1);
    }
  }
  const services = names.map((name) => {
    if (!allowedName(name)) fail();
    const file = "services/" + name + "/service.json";
    owned(file);
    const spec = decode(data.get(file));
    if (spec.name !== name || !["go", "external"].includes(spec.runtime)) fail();
    if (spec.runtime === "go" && !["sqlite", "postgres"].includes(spec.database)) fail();
    const items = Array.from(modules.get(name) || []).sort();
    const owns = spec.owns || [],
      requires = Object.keys(spec.requires || {});
    if (
      !Array.isArray(owns) ||
      !owns.every((value) => typeof value === "string") ||
      !requires.every((dep) => names.includes(dep))
    )
      fail();
    members.set(name, { name, modules: items, owns, requires });
    return {
      name,
      runtime: spec.runtime,
      database: spec.runtime === "go" ? spec.database : "",
      modules: items.length,
    };
  });
  // A sync carries untracked local modules forward. Its release receipt
  // describes only the generated baseline, while the directory shows both.
  const managed = services.map((service) => ({ ...service, modules: tracked.get(service.name) || 0 }));
  return { services, managed, members, sourceHash: digest([...hashes]) };
}

function manifestHash(manifest, source) {
  const bytes = regular(manifest);
  const doc = decode(bytes);
  if (!Array.isArray(doc.services) || !doc.services.length)
    fail("Choose a Go manifest with one or more services.");
  const files = new Map([[manifest, hash(bytes)]]);
  const charge = require("./source-budget")();
  for (const spec of doc.services) {
    if (!allowedName(spec.name)) fail("Check the service names in the Go manifest.");
    for (const key of ["openapi", "privateAPI", "asyncapi"]) {
      const ref = spec[key];
      if (!ref) continue;
      if (
        typeof ref !== "string" ||
        path.isAbsolute(ref) ||
        ref.split(/[\\/]/).some((part) => !part || part === ".." || part === ".")
      )
        fail();
      const file = path.join(source, ref);
      if (!inside(file, source)) fail();
      if (!files.has(file)) {
        const data = regular(file);
        charge(data.length, ref);
        files.set(file, hash(data));
      }
    }
  }
  return digest([...files]);
}

function identity(root, file) {
  const stat = directory(root);
  if (!file) return { root, stat };
  directory(path.dirname(file), true);
  const bytes = regular(file, 16384, true);
  const p = decode(bytes);
  if (!exact(p, ["manifest", "output"]) && !exact(p, ["manifest", "output", "envDir"])) fail();
  if (!Object.values(p).every(canonical)) fail();
  const source = path.dirname(p.manifest),
    parent = path.dirname(p.output);
  if (root === source && path.basename(p.manifest) !== "workspace.json")
    fail("Choose the same workspace.json that identifies the open folder.");
  if (
    (root !== source && root !== p.output) ||
    overlap(source, p.output) ||
    inside(file, source) ||
    inside(file, p.output) ||
    (p.envDir && (overlap(p.envDir, p.output) || overlap(p.envDir, source)))
  )
    fail();
  const sourceId = directory(source),
    parentId = directory(parent);
  const envId = p.envDir && directory(p.envDir, true);
  const tool = cli(p.output, source);
  const name = path.basename(p.output);
  if (!/^[a-z0-9][a-z0-9_.-]{0,95}$/i.test(name)) fail("Use a simple workspace folder name.");
  const locks = path.resolve(
    process.env.KIMEPOP_GUI_HOME || path.join(os.homedir(), ".kimepop", "console"),
    digest(["go-manifest", p.output]),
  );
  if (overlap(locks, p.output) || overlap(locks, source)) fail();
  fs.mkdirSync(locks, { recursive: true, mode: 0o700 });
  directory(locks, true);
  return {
    ...p,
    root,
    source,
    stat,
    tool,
    locks,
    name,
    scope: digest([file, hash(bytes), sourceId, parentId, envId]),
  };
}

function snapshot(binding, copy) {
  const { manifest, source, output, tool, scope } = binding;
  const installed = !!exists(output);
  const entry = installed ? directory(output) : null;
  const current = installed ? inventory(output, copy) : { services: [], sourceHash: null };
  const revision = digest([scope, entry, manifestHash(manifest, source), tool.identity, current.sourceHash]);
  return { ...current, revision, entry, installed };
}

function staging(binding) {
  const base = fs.realpathSync(os.tmpdir());
  if (
    [binding.output, binding.source, binding.envDir, binding.locks].some((root) => root && inside(base, root))
  )
    fail("Use a temporary folder outside your workspace and settings.");
  return fs.mkdtempSync(path.join(base, "kp-workspace-"));
}

function sqliteFile(file, binding) {
  const reserved = [binding.output, binding.source, binding.envDir, binding.locks];
  if (!canonical(file) || reserved.some((root) => root && inside(file, root)) || /[?#]/.test(file))
    fail("Use a private SQLite file outside the workspace, settings and command history.");
  directory(path.dirname(file), true);
  const before = exists(file);
  if (!before) return;
  if (!before.isFile() || before.nlink !== 1 || fs.realpathSync(file) !== file) fail();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd),
      header = Buffer.alloc(16);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      before.dev !== stat.dev ||
      before.ino !== stat.ino ||
      stat.uid !== process.getuid() ||
      stat.mode & 0o022 ||
      fs.readSync(fd, header) !== 16 ||
      header.toString("latin1") !== "SQLite format 3\0"
    )
      fail("Choose an existing SQLite database or a new path in a private directory.");
  } finally {
    fs.closeSync(fd);
  }
}

function endpoint(config, driver, binding) {
  if (driver === "sqlite") {
    sqliteFile(config, binding);
    return config;
  }
  const uri = new URL(config);
  const options = [...uri.searchParams.keys()];
  if (
    !["postgres:", "postgresql:"].includes(uri.protocol) ||
    uri.hostname !== "127.0.0.1" ||
    !uri.username ||
    !/^\/[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(uri.pathname) ||
    uri.hash ||
    options.some((key) => !["sslmode", "search_path"].includes(key)) ||
    new Set(options).size !== options.length
  )
    fail();
  return [uri.hostname, Number(uri.port || 5432), uri.pathname].join("|");
}

// workspace up starts an enterprise service. Check local prerequisites before
// presenting a launch decision. The generated service retains all authority
// over authentication, remote discovery and final readiness.
function enterpriseFiles(binding, config, name) {
  const issue = (detail) => fail("Check the enterprise settings for " + name + ". " + detail);
  const present = (value) => typeof value === "string" && value.length && value.trim() === value;
  if (![config.JWT_ISSUER, config.JWT_AUDIENCE, config.TENANT_ID, config.SERVICE_PURPOSE].every(present))
    issue("Supply the issuer, audience, tenant and service purpose in its private file.");
  const federation = Object.hasOwn(config, "KIMEPOP_WORKLOAD_ISSUERS");
  const keys = Boolean(config.JWT_PUBLIC_KEYS);
  if (
    [keys, config.OIDC_DISCOVERY === "true", federation].filter(Boolean).length !== 1 ||
    (federation && !present(config.KIMEPOP_WORKLOAD_ISSUERS))
  )
    issue("Configure exactly one source of verification keys.");
  if (keys) {
    try {
      const records = readComparisonJSON(config.JWT_PUBLIC_KEYS);
      if (
        !records ||
        typeof records !== "object" ||
        Array.isArray(records) ||
        !Object.keys(records).length ||
        Object.entries(records).some(
          ([id, value]) => !id.trim() || typeof value !== "string" || !/^[\w-]{43}$/.test(value),
        )
      )
        throw Error();
    } catch {
      issue("Check the public verification keys in its private file.");
    }
  }
  const data = {};
  try {
    for (const key of ["TLS_CA_FILE", "TLS_CERT_FILE", "TLS_KEY_FILE"]) {
      const file = config[key];
      if (!canonical(file) || inside(file, binding.output) || inside(file, binding.source)) throw Error();
      data[key] = regular(file, 1 << 20, key === "TLS_KEY_FILE");
    }
    new X509Certificate(data.TLS_CA_FILE);
    createSecureContext({
      cert: data.TLS_CERT_FILE,
      key: data.TLS_KEY_FILE,
      ca: data.TLS_CA_FILE,
      minVersion: "TLSv1.3",
    });
  } catch {
    issue("Check the local certificate, matching private key and trusted authority files.");
  }
  return data;
}

function settings(binding, services, names, copy) {
  if (!binding.envDir || !Array.isArray(names) || !names.length || new Set(names).size !== names.length)
    fail("Choose one or more distinct Go services.");
  const databases = new Set(),
    fingerprints = [];
  if (copy) fs.mkdirSync(copy, { mode: 0o700 });
  for (const name of names) {
    const member = services.find((s) => s.name === name && s.runtime === "go");
    if (!member) fail("Select only Go services owned by this workspace.");
    const bytes = regular(path.join(binding.envDir, name + ".json"), 1 << 20, true);
    const config = decode(bytes);
    const db = endpoint(config.DATABASE_URL, member.database, binding);
    if (databases.has(db)) fail("Give each service its own database.");
    databases.add(db);
    fingerprints.push(hash(bytes));
    for (const [key, contents] of Object.entries(enterpriseFiles(binding, config, name))) {
      fingerprints.push(hash(contents));
      if (copy) {
        config[key] = path.join(copy, name + "." + key);
        fs.writeFileSync(config[key], contents, { flag: "wx", mode: 0o600 });
      }
    }
    if (copy)
      fs.writeFileSync(path.join(copy, name + ".json"), JSON.stringify(config), { flag: "wx", mode: 0o600 });
  }
  return digest(fingerprints);
}

const privateJSON = (file) => decode(regular(file, 16 << 20, true));
module.exports = {
  identity,
  snapshot,
  inventory,
  settings,
  staging,
  allowedName,
  directory,
  fail,
  exists,
  privateJSON,
};
