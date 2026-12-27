// Only update reviewed, unmodified copies. A customized guard must never be
// replaced just to make an account feature appear available.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { resolveProject, UserError } = require("../utils/project");
const { oidcDependencies } = require("../templates/core/iam/oidcProfile");

const preset = path.join(__dirname, "../templates/presets/iam");
const project = path.join(__dirname, "../templates/project");
const policyPath = "src/modules/auth/account-policy";
const assignments = policyPath + "/assignments.js";
const registry = "src/modules/roles/_generated/permissions.registry.js";
const configFile = "src/config/index.js";
const sessionHelper = "src/core/iam/sessionIssuer.js";
const archiveSession = "src/modules/sessions/use-cases/archiveSession.js";
const tenantHelper = "src/core/iam/tenantScope.js";
const tokens = "src/core/iam/tokens.js";
const provider = "src/core/iam/oidc.js";
const profile = "src/core/iam/oidcProfile.js";
// These two stock files predate the optional human-only profile. They
// continue to support existing OIDC selections and embedded account policy,
// but cannot enforce a newly restricted selection.
const priorHumanCheck = {
  [provider]: "99e8cd28a43e486bf0047e20329826fe97e6dc4e24321f0413a78acc57527789",
  [profile]: "c2cd4c56ecbbed2928d2332bd51c2d0007e05349e5dbc8ef76f259276fd6f75b",
};
const links = "src/core/service-links/index.js";
const middleware = "src/middleware/authenticate.js";
const priorConsumer = {
  [provider]: "ba1359ae507f7aff56dec2008d7969fae7f1723148a0fbffb974863519f3cd6f",
  [profile]: "35baac2aaaf45718b94f10cc4cdc0ccbc0f6368907651d0d74f4211f8a3cd1a7",
  [sessionHelper]: "ab41b849c47467dd2b7f7086fa24d46954aca29eee16a3ecd4c07f113554711c",
  [middleware]: "d3c8f7cdad2dc95a4b8c1783afcafeed1675c929e8e884c342529f476176bce7",
  [links]: "9ee21b8eb12adcae496431aba1d7be1db1129eda12360b1670d4a365e4e9c2d5",
};
// The last stock pair before live record grants. An older service without a
// record policy needs the normal framework upgrade, never just these files.
const priorRecordChecks = {
  "db/recordScope.js": "684c937956007699a095a76e3228bf1d8221953e1d352e38c4a5a0ab2f655d03",
  "utils/controllerCallback.js": "ea93f3b971cd6734316e8a4c14c3b1b6562c2eb4712b94d5853a6eea3afbf880",
};
// These exact releases already enforce live record grants. This check is
// only for that contract. Replay and contextual policies each require their
// own installed runtime checks in reviewProtection.
const liveRecordImplementations = {
  "db/recordScope.js": ["52096e3425cf71d36be728c8eab43a956b310a90a77e5f3668f00c175a1d7cd1"],
  "utils/controllerCallback.js": [
    "5642c8838fa6a469072f6b5863d6ba2f97efcee4a68b160679d4cd02ff0c11ed",
    "d93bc890ea97f2c7b3a4042da4b3b653944e121fd9ca3a8293514ebde8099287",
  ],
};
const dependencies = { "@simplewebauthn/server": "13.3.3", otpauth: "9.6.0" };
// Generated token helpers before actor and grant validation, with and
// without the workflow principal check. Only these exact copies can refresh.
const priorTokens = [
  "8ed26cd9492ceafcdbe4545a3825c185e9eb14bb25ba2f888059ae288cff81b9",
  "c528f7c3ad6a315f5ef845268e7bfb6aa9d1cababdcdc27a76c90b568a226ed9",
];
// Exact generated account-policy files before temporary grants. Keep older
// session-binding upgrades available without accepting authored changes.
const priorAssignments = {
  [policyPath + "/config.js"]: "2dc8d886220938bbf5c29a00b10dc93801d763a3c2d70d6a35291f06b28c8d90",
  [policyPath + "/routes.js"]: "b04b21ee41c71b7b77eeaf4d8050cd009a7f44dc80a46a6565f061299256fdf7",
  [policyPath + "/store.js"]: "28c7aed89bb324ea62ae4682d256d84ac78fa6dbf67cc279aeab53f3953e752f",
};
// SHA-256 of the unmodified generated sources before session binding.
const prior = {
  [archiveSession]: "686ee0eba880c6f877ced99dd18836ab76e242775aac41dd2b4cc84197c92779",
  [sessionHelper]: "aadafd6456d54c4e0cdbd92af19dfb14c289a3e4c177087d99ffdf0ad6eac57f",
  [policyPath + "/auth.js"]: "aff5b3b711396c299cdf5d19c07a23d495c1eeb9a8b31191f253d42fbe38ceef",
  [policyPath + "/store.js"]: "1e8654a8266486849e42a1a9f3088bbb0b94c699dcaa628e036028ef24f3a8bc",
  [policyPath + "/manage.js"]: "5c4d229b31b7d51c1750a85ed9a2e11034f1e2cc205c7befcac33c30c207f66c",
  [tokens]: "5d4051430efe1e1aa07a0268d623e74e414293cc63b1fe4afa4de633e5d47ac8",
  "src/db.js": "03c86c5babb7ce4042a65c39612da0d89a66e230ac11a9db44f7216e093b78b0",
  "src/middleware/authenticate.js": "b814547f40ab8843e1cabf61a7bc4ff59cf57ba9c7d69ea4eb78c554778f1e53",
  "src/modules/auth/routes/authRoutes.js": "b436b45e1e79a6a7e4037375d9dacd2c1054ce43a31c97711fbfbb5da726810a",
  "src/modules/users/use-cases/createUser.js":
    "1f1a64c8970c0f2be4f9e99e1797d6af167729aa9aaaa38f3acd175824818285",
};

function sourceMap() {
  return {
    [configFile]: path.join(project, "src/config/index.js.ejs"),
    [provider]: path.join(__dirname, "../templates/core/iam/oidc.js"),
    [profile]: path.join(__dirname, "../templates/core/iam/oidcProfile.js"),
    [links]: path.join(__dirname, "../templates/core/service-links/index.js"),
    [tenantHelper]: path.join(__dirname, "../templates/core/iam/tenantScope.js"),
    [tokens]: path.join(__dirname, "../templates/core/iam/tokens.js"),
    [sessionHelper]: path.join(__dirname, "../templates/core/iam/sessionIssuer.js"),
    "src/db.js": path.join(project, "src/db.js.ejs"),
    [middleware]: path.join(project, "src/middleware/authenticate.js.ejs"),
    "src/modules/auth/routes/authRoutes.js": path.join(preset, "auth/routes/authRoutes.js"),
    "src/modules/users/use-cases/createUser.js": path.join(preset, "overrides/users/use-cases/createUser.js"),
    [archiveSession]: path.join(preset, "overrides/sessions/use-cases/archiveSession.js"),
    ...Object.fromEntries(
      fs
        .readdirSync(path.join(preset, "auth/account-policy"))
        .map((name) => [policyPath + "/" + name, path.join(preset, "auth/account-policy", name)]),
    ),
  };
}
function read(root, name) {
  let current = root;
  for (const part of name.split("/")) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new UserError("Unsafe symlink in " + name);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  const info = fs.statSync(current);
  if (!info.isFile() || info.size > 1024 * 1024) throw new UserError("Unexpected project file " + name);
  return fs.readFileSync(current, "utf8");
}
// Do not execute a project's registry or its module specs in the console.
// Preserve every existing permission and only extend byte-for-byte stock
// registries. Re-rendering both versions catches edits outside the data rows.
function extendRegistry(root, changes) {
  const old = read(root, registry);
  const { generatedBanner } = require("../utils/fs");
  const { generatePermissionRegistry, REGISTRY_SOURCE_LABEL } = require("../generators/permissionRegistry");
  const { grantOperations } = require("../templates/presets/iam/auth/account-policy/assignments");
  const specs = [];
  const render = () => generatedBanner("js", REGISTRY_SOURCE_LABEL) + generatePermissionRegistry(specs);
  const reject = () => {
    throw new UserError("Review " + registry + " and regenerate its original contents before upgrading IAM.");
  };
  if (!old) reject();
  try {
    for (const [, camelSingular, json] of old.matchAll(/^  ([a-zA-Z_][a-zA-Z0-9_]*): (\[.*\]),$/gm)) {
      const permissions = JSON.parse(json);
      if (Object.hasOwn(Object.prototype, camelSingular) ||
        !Array.isArray(permissions) || permissions.some((p) => typeof p !== "string")) reject();
      specs.push({ naming: { camelSingular }, permissions });
    }
  } catch {
    reject();
  }
  if (!specs.length || old.replaceAll("\r\n", "\n") !== render()) reject();
  specs.push({ naming: { camelSingular: "user" }, permissions: grantOperations });
  const next = render();
  if (old !== next) changes.push({ name: registry, old, next });
}
function addProviderDependencies(current, pkg, changes) {
  const conflict = () => {
    throw new UserError("Review the existing OIDC package versions and overrides before upgrading IAM.");
  };
  current.dependencies ??= {};
  current.overrides ??= {};
  const object = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (!object(current.dependencies) || !object(current.overrides)) conflict();
  let changed = false;
  for (const [key, version] of Object.entries(oidcDependencies)) {
    if (Object.hasOwn(current.dependencies, key) && current.dependencies[key] !== version) conflict();
    if (Object.hasOwn(current.overrides, key) && key !== "openid-client") conflict();
    if (current.dependencies[key] !== version) changed = true;
    current.dependencies[key] = version;
  }
  const pinned = { jose: "$jose", oauth4webapi: "$oauth4webapi" };
  const overrides = current.overrides["openid-client"];
  if (overrides !== undefined && (!object(overrides) || Object.keys(overrides).length !== 2 ||
      Object.keys(pinned).some((key) => overrides[key] !== pinned[key]))) conflict();
  if (overrides === undefined) {
    changed = true;
    current.overrides["openid-client"] = pinned;
  }
  if (changed) changes.push({ name: "package.json", old: pkg, next: JSON.stringify(current, null, 2) + "\n" });
}
function recordChecks(root) {
  const result = [];
  for (const [relative, prior] of Object.entries(priorRecordChecks)) {
    const name = "src/core/" + relative;
    const old = read(root, name);
    if (!result.length && old === null) return [];
    const next = fs.readFileSync(path.join(__dirname, "../templates/core", relative), "utf8");
    const text = old?.replaceAll("\r\n", "\n");
    const digest = text && createHash("sha256").update(text).digest("hex");
    result.push({
      current: text === next.replaceAll("\r\n", "\n") ||
        liveRecordImplementations[relative].includes(digest),
      stock: digest === prior,
      change: { name, old, next },
    });
  }
  return result;
}
function plan(root, install = false) {
  const changes = [];
  const pkg = read(root, "package.json");
  if (!pkg) throw new UserError("A generated package.json is required.");
  const current = JSON.parse(pkg);
  const modules = ["users", "roles", "sessions", "auth"].filter((name) =>
    read(root, "src/modules/" + name + "/index.js"),
  );
  const consumer = !install && modules.length === 0;
  const sql = current.kimepop?.database;
  if (sql && !["sqlite", "mysql", "postgres"].includes(sql))
    throw new UserError("Unsupported Node database.");
  if (!install && !consumer && modules.length !== 4)
    throw new UserError("Resolve partial IAM module ownership before upgrading.");
  if (consumer) {
    addProviderDependencies(current, pkg, changes);
    const checks = recordChecks(root);
    if (checks.some((entry) => entry.stock)) {
      for (const { current, stock, change } of checks) {
        if (current) continue;
        if (!stock)
          throw new UserError("Review " + change.name + " before upgrading record checks. No changes applied.");
        changes.push(change);
      }
    }
  } else {
    current.dependencies ||= {};
    for (const [name, version] of Object.entries(dependencies)) {
      if (current.dependencies[name] && current.dependencies[name] !== version)
        throw new UserError("Review the existing " + name + " version in package.json before enabling IAM.");
      current.dependencies[name] = version;
    }
    if (sql && current.kimepop.iam !== undefined && current.kimepop.iam !== "local")
      throw new UserError(
        "Resolve the existing IAM provider in package.json before installing local accounts.",
      );
    const needsMarker = sql && current.kimepop.iam !== "local";
    if (needsMarker) current.kimepop.iam = "local";
    if (needsMarker || !Object.keys(dependencies).every((k) => JSON.parse(pkg).dependencies?.[k]))
      changes.push({ name: "package.json", old: pkg, next: JSON.stringify(current, null, 2) + "\n" });
  }
  for (const [name, file] of Object.entries(sourceMap())) {
    if (consumer && ![configFile, tenantHelper, tokens, sessionHelper, middleware, provider, profile, links].includes(name))
      continue;
    if (!consumer && [provider, profile, links].includes(name)) continue;
    if (install && name.startsWith("src/modules/")) continue;
    const old = read(root, name);
    // An older consumer without service links has no second verifier to upgrade.
    if (name === links && old === null) continue;
    let next = fs.readFileSync(file, "utf8");
    if (name === configFile && old) {
      const inputs = { projectName: current.name, database: current.kimepop?.database || "mongodb" };
      next = require("ejs").render(next, inputs);
      if (old === next) continue;
      const baseline = [
        "// Load .env before anything reads process.env. Everything else in the",
        "// codebase reads from the frozen object below, never process.env directly",
        "// (CLAUDE.md §20).",
        'require("dotenv").config({ path: path.join(__dirname, "..", "..", ".env") });',
        "",
        "",
      ].join("\n");
      // Compare whole stock renders only. Never rewrite the user's own source
      // or infer ownership from an isolated matching configuration stanza.
      const beforeProvider = next
        .replace(/if \(process.env.OIDC_DISCOVERY === "true"\) \{[\s\S]*?\} else if /, "if ")
        .replace(/  if \(local.OIDC_DISCOVERY.*\n.*\n/, "")
        .replace(/if \(process.env.OIDC_DISCOVERY !== "true" &&[\s\S]*?throw Error\("OIDC requires explicit discovery."\);\n/, "")
        .replace('jwtSecret: process.env.OIDC_DISCOVERY === "true" ? undefined : isProduction', 'jwtSecret: isProduction');
      const previous =
        beforeProvider.slice(0, beforeProvider.indexOf("// Load .env")) +
        baseline +
        beforeProvider.slice(beforeProvider.indexOf("function required("));
      const previousIsolated = beforeProvider.replace(
        "  for (const [name, value] of Object.entries(local)) process.env[name] ??= value;",
        "  dotenv.populate(process.env, local);",
      );
      if (![previous, previousIsolated, beforeProvider].includes(old.replaceAll("\r\n", "\n")))
        throw new UserError("Review customized " + configFile + " before upgrading identity settings.");
      changes.push({ name, old, next });
      continue;
    }
    if (name === "src/db.js" && sql) {
      next = fs.readFileSync(path.join(project, "../sql/src/db.js.ejs"), "utf8");
      if (old === next) continue;
      const before = old && createHash("sha256").update(old.replaceAll("\r\n", "\n")).digest("hex");
      if (before !== "d95c2140996bf56598e7cd278ecb94790fbd3b7f442d83950d96a388a86c2ebf")
        throw new UserError(
          "Upgrade the SQL service first or review your customized src/db.js. No changes applied.",
        );
      changes.push({ name, old, next });
      continue;
    }
    if (name === "src/db.js" && old) {
      // Preserve the migration guard exactly where the revisions codemod
      // placed it. An IAM upgrade must not require a newer framework.
      const hook = next.slice(
        next.indexOf("  if (process.env.KIMEPOP_ACCOUNT_POLICY"),
        next.indexOf("  return mongoose.connection;"),
      );
      if (!hook.startsWith("  if (process.env.KIMEPOP_ACCOUNT_POLICY"))
        throw new UserError("Unknown account hook.");
      const basic = old.replace(hook, "");
      const previous = createHash("sha256").update(basic.replaceAll("\r\n", "\n")).digest("hex");
      const withWarning = next.replace(hook, "");
      const withoutWarning = withWarning
        .split("\n")
        .filter(
          (line) =>
            !line.includes("supportsTransactions(mongoose)") && !line.includes("Audited writes require"),
        )
        .join("\n");
      if (previous === prior[name] || basic === withWarning || basic === withoutWarning) {
        next = basic.replace("  return mongoose.connection;", hook + "  return mongoose.connection;");
        if (old === next) continue;
        changes.push({ name, old, next });
        continue;
      }
    }
    if (old === next) continue;
    const known = [prior[name], priorAssignments[name], priorConsumer[name], priorHumanCheck[name]];
    if (name === tokens) known.push(...priorTokens);
    if (
      (old === null &&
        name !== provider &&
        name !== profile &&
        name !== sessionHelper &&
        name !== tenantHelper &&
        !name.startsWith(policyPath + "/")) ||
      (old !== null &&
        !known.includes(
          createHash("sha256").update(old.replaceAll("\r\n", "\n")).digest("hex")))
    )
      throw new UserError(
        "Review your authored " + name + " before upgrading account policy. No changes applied.",
      );
    changes.push({ name, old, next });
  }
  if (!install && !consumer && changes.some(({ name }) => name === assignments))
    extendRegistry(root, changes);
  return changes;
}
function apply(root, changes) {
  const written = [];
  const replace = (name, value) => {
    const dest = path.join(root, name);
    if (value === null) return fs.unlinkSync(dest);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + "." + randomUUID();
    try {
      fs.writeFileSync(tmp, value, {
        flag: "wx",
        mode: fs.existsSync(dest) ? fs.statSync(dest).mode : 0o600,
      });
      fs.renameSync(tmp, dest);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  };
  try {
    for (const change of changes) {
      if (read(root, change.name) !== change.old) throw new UserError("Concurrent edit to " + change.name);
      replace(change.name, change.next);
      written.push(change);
    }
  } catch (error) {
    for (const { name, next, old } of written.reverse()) if (read(root, name) === next) replace(name, old);
    throw error;
  }
}
function compatibleChanges(root, humanOnly = false) {
  const changes = plan(root);
  if (humanOnly) return changes;
  const previous = changes.filter(({ name, old }) => old !== null && Object.hasOwn(priorHumanCheck, name) &&
    createHash("sha256").update(old.replaceAll("\r\n", "\n")).digest("hex") === priorHumanCheck[name]);
  return previous.length === 2 ? changes.filter(change => !previous.includes(change)) : changes;
}
function ready(root, approvedRecords = false, humanOnly = false) {
  try {
    if (approvedRecords) {
      const checks = recordChecks(root);
      if (!checks.length || checks.some((entry) => !entry.current)) return false;
    }
    return compatibleChanges(root, humanOnly).length === 0;
  } catch {
    return false;
  }
}
// An issuer built immediately before temporary access still understands the
// existing password, second-factor and session policy. Keep it usable while
// the developer reviews the optional upgrade. Reject mixed or authored code.
function supportsPolicy(root) {
  try {
    // The exact former archive action does not affect authentication or
    // account policy. Keep sign-in available until its upgrade is reviewed.
    const changes = compatibleChanges(root).filter(({ name }) => name !== registry && name !== archiveSession);
    if (!changes.length) return true;
    return changes.length === Object.keys(priorAssignments).length + 1 &&
      changes.every(({ name, old }) => name === assignments ? old === null :
        old !== null && Object.hasOwn(priorAssignments, name) &&
        createHash("sha256").update(old.replaceAll("\r\n", "\n")).digest("hex") === priorAssignments[name]);
  } catch {
    return false;
  }
}
function upgradeIam({ dryRun = false } = {}) {
  const { root } = resolveProject();
  const changes = plan(root);
  if (!dryRun) apply(root, changes);
  console.log(dryRun ? "Planned IAM changes" : "IAM sources checked", changes.length);
  for (const { name } of changes) console.log(name);
  if (changes.some(({ name }) => name === "package.json"))
    console.log(
      "Run npm install after applying the upgrade. Set KIMEPOP_ACCOUNT_POLICY only on the local issuer.",
    );
}
module.exports = { upgradeIam, plan, apply, ready, supportsPolicy, accountDependencies: Object.freeze({ ...dependencies }) };
