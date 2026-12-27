// A console operator independently approves one operation on an exact local
// service. Project values never select the profile, archive or executable.
// Only the installed Go binary or the console's own Node adapter can use
// these credentials. Never load a project executable to inspect a tenant.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");

const fail = () => {
  throw new UserError("Check the private tenant operation profile, service scope and local files.");
};
const own = (stat) =>
  typeof process.getuid === "function" && stat.uid === process.getuid() && !(stat.mode & 0o077);
const localName = (value) => typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{0,95}$/i.test(value);
const outside = (file, root) => file !== root && !file.startsWith(root + path.sep);
const exact = (obj, allowed) =>
  !!obj &&
  typeof obj === "object" &&
  !Array.isArray(obj) &&
  Object.keys(obj).length === allowed.length &&
  allowed.every((key) => Object.hasOwn(obj, key));
function regular(file, privateFile = true) {
  if (typeof file !== "string" || !path.isAbsolute(file) || fs.realpathSync(file) !== file) fail();
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) fail();
  if (privateFile && (stat.uid !== BigInt(process.getuid()) || stat.mode & 0o077n)) fail();
  return [String(stat.dev), String(stat.ino)];
}
function folder(dir, root) {
  if (!path.isAbsolute(dir) || fs.realpathSync(dir) !== dir || !outside(dir, root)) fail();
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || !own(stat)) fail();
  return [stat.dev, stat.ino];
}
// These two contracts are both flat. JSON.parse alone silently chooses the
// last conflicting ID, tenant or destination, even with escaped key names.
function unambiguous(raw, object) {
  let keys = 0;
  for (const token of raw.matchAll(/"(?:[^"\\]|\\.)*"/gu)) {
    if (/^\s*:/u.test(raw.slice(token.index + token[0].length))) keys++;
  }
  return keys === Object.keys(object).length;
}
function readProfile(file, root) {
  folder(path.dirname(file), root);
  regular(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || !own(stat) || stat.nlink !== 1 || stat.size > 16384) fail();
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(fd));
    const object = JSON.parse(raw);
    if (!unambiguous(raw, object) || !Object.values(object).every((value) => typeof value === "string"))
      fail();
    return object;
  } finally {
    fs.closeSync(fd);
  }
}
function command(name, root) {
  const candidates = path.isAbsolute(name)
    ? [name]
    : (process.env.PATH || "")
        .split(path.delimiter)
        .filter(path.isAbsolute)
        .map((dir) => path.join(dir, name));
  if (!path.isAbsolute(name) && name !== "kimepop-go") fail();
  const file = fs.realpathSync(candidates.find((candidate) => fs.existsSync(candidate)));
  const stat = fs.statSync(file);
  if (!outside(file, root) || !stat.isFile() || stat.mode & 0o022) fail();
  fs.accessSync(file, fs.constants.X_OK);
  return { file, stamp: [stat.dev, stat.ino, stat.size, stat.ctimeMs] };
}

// This path never accepts a hostname, a redirect, an alternate host, a
// server configuration fragment or inherited PostgreSQL client options.
function postgres(value) {
  const raw =
    typeof value === "string" &&
    /^postgres:\/\/([a-z][a-z0-9_]{0,62}):[a-zA-Z0-9._~-]{16,256}@127\.0\.0\.1:([1-9][0-9]{3,4})\/([a-z][a-z0-9_]{0,62})\?sslmode=(disable|verify-full)&search_path=([a-z][a-z0-9_]{0,62})$/.exec(
      value,
    );
  if (
    !raw ||
    Number(raw[2]) < 1024 ||
    Number(raw[2]) > 65535 ||
    raw[5].startsWith("pg_") ||
    raw[5] === "information_schema"
  )
    fail();
  return {
    user: raw[1],
    port: raw[2],
    database: raw[3],
    ssl: raw[4],
    schema: raw[5],
    label: raw[3] + "/" + raw[5],
  };
}
function localDatabases(p, env, file, root) {
  const { source, destination, archive, driver } = p;
  if (driver === "postgres") {
    if (source !== env.DATABASE_URL) fail();
    const current = postgres(source);
    const target = destination ? postgres(destination) : current;
    if (
      current.port !== target.port ||
      current.ssl !== target.ssl ||
      (destination && current.label === target.label)
    )
      fail();
    return {
      identities: [],
      description: {
        database: target.label,
        port: target.port,
        ...(destination && { active: current.label }),
      },
    };
  }
  if (source !== path.resolve(root, env.DATABASE_URL) || !localName(path.basename(source))) fail();
  const identities = [regular(source, false)];
  if (destination) {
    if (
      destination === source ||
      !localName(path.basename(destination)) ||
      path.basename(destination) === path.basename(source) ||
      !/\.(?:sqlite3?|db)$/.test(destination) ||
      [archive, file].some((other) => path.dirname(other) === path.dirname(destination))
    )
      fail();
    identities.push(folder(path.dirname(destination), root), regular(destination));
  }
  return {
    identities,
    description: {
      database: path.basename(destination || source),
      ...(destination && { active: path.basename(source) }),
    },
  };
}

const common = ["root", "service", "driver", "tenant", "audience", "purpose", "operation", "source"];
function provisionDetails(p, env) {
  const { driver, owner, schema, role, source } = p;
  if (
    !exact(p, [...common, "owner", "schema", "role"]) ||
    driver !== "postgres" ||
    source !== env.DATABASE_URL
  )
    fail();
  const current = postgres(source),
    admin = postgres(owner);
  const id = (value) =>
    typeof value === "string" &&
    /^[a-z][a-z0-9_]{0,62}$/.test(value) &&
    !value.startsWith("pg_") &&
    !["public", "information_schema"].includes(value);
  if (
    current.port !== admin.port ||
    current.ssl !== admin.ssl ||
    current.database !== admin.database ||
    !id(role) ||
    !id(schema) ||
    schema === current.schema ||
    [current.user, admin.user].includes(role)
  )
    fail();
  return {
    identities: [],
    description: {
      active: current.label,
      database: current.database + "/" + schema,
      schema,
      role,
      port: current.port,
    },
    variables: { DATABASE_URL: owner, KIMEPOP_TENANT_ROLE: role, KIMEPOP_TENANT_SCHEMA: schema },
  };
}
function validateTransfer(p, file, fields) {
  const { operation, key, archive, destination } = p;
  const restore = operation === "tenant-import";
  if (
    !exact(p, [...fields, "key", "archive", ...(restore ? ["destination"] : [])]) ||
    (!restore && operation !== "tenant-export") ||
    typeof key !== "string" ||
    !/^[A-Za-z0-9+/]{43}=$/.test(key) ||
    Buffer.from(key, "base64").toString("base64") !== key ||
    typeof archive !== "string" ||
    path.normalize(archive) !== archive ||
    !localName(path.basename(archive)) ||
    !archive.endsWith(".kpt") ||
    path.dirname(file) === path.dirname(archive) ||
    (restore && (typeof destination !== "string" || !destination))
  )
    fail();
  return restore;
}
function transferDetails(p, env, file, root) {
  const { source, key, archive, destination } = p;
  const restore = validateTransfer(p, file, common);
  const { identities, description } = localDatabases(p, env, file, root);
  identities.push(folder(path.dirname(archive), root));
  if (restore) identities.push(regular(archive));
  return {
    identities,
    description: { ...description, archive: path.basename(archive) },
    variables: {
      DATABASE_URL: restore ? destination : source,
      KIMEPOP_TRANSFER_PATH: archive,
      KIMEPOP_TRANSFER_KEY: key,
    },
  };
}

module.exports = function profile(ctx) {
  const { root, settings, read, cli, deployment } = ctx;
  const { design, revision } = read();
  const node = design.runtime === "node" && !design.enterprise &&
    ["sqlite", "postgres"].includes(design.nodeDatabase);
  const go = design.runtime === "go" && design.enterprise &&
    ["sqlite", "postgres"].includes(design.database);
  if (deployment || !(node || go))
    throw new UserError("Open a supported Go enterprise project or a Node.js service with isolated tenants.");
  const file = process.env.KIMEPOP_GUI_TENANT_OPERATIONS;
  if (!file) return;
  try {
    if (settings.config().binding || settings.oidcStatus()) fail();
    const p = readProfile(file, root);
    if (node)
      return require("./tenant-node-profile")(ctx, { design, revision, p, file }, {
        folder, regular, localName, outside, validateTransfer, fail,
      });
    if (cli.length !== 1) fail();
    const env = settings.migrationEnvironment();
    const { service, driver, tenant, audience, purpose, operation, archive } = p;
    if (
      p.root !== root ||
      service !== design.name ||
      driver !== design.database ||
      !localName(service) ||
      ![tenant, purpose, audience].every(
        (name) => typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,127}$/.test(name),
      ) ||
      tenant !== env.TENANT_ID ||
      audience !== env.JWT_AUDIENCE ||
      purpose !== env.SERVICE_PURPOSE
    )
      fail();
    const { identities, description, variables } =
      operation === "tenant-provision" ? provisionDetails(p, env) : transferDetails(p, env, file, root);
    const binary = command(cli[0], root);
    const rootStat = fs.statSync(root);
    const scope = [rootStat.dev, rootStat.ino, p, identities];
    const fingerprint = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
    return {
      summary: { action: operation, service, driver, tenant, audience, purpose, ...description },
      profile: fingerprint(scope),
      revision: fingerprint([scope, binary.stamp, settings.snapshot().revision, revision]),
      source: revision,
      archive,
      command: binary.file,
      environment: { TENANT_ID: tenant, JWT_AUDIENCE: audience, SERVICE_PURPOSE: purpose, ...variables },
    };
  } catch {
    fail();
  }
};
module.exports.exact = exact;
module.exports.regular = regular;
module.exports.unambiguous = unambiguous;
