// Only the package manifest shipped with this version of the generator can
// enter a managed install. Never run npm in the selected project, evaluate its
// JavaScript, forward its configuration or replace an existing package tree.
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const ejs = require("ejs");
const { accountDependencies } = require("../commands/upgradeIam");
const { UserError } = require("../utils/project");
const { tool } = require("./operation-runtime");

const blocked = [
  "node_modules",
  "package-lock.json",
  "npm-shrinkwrap.json",
  ".npmrc",
  ".pnp.cjs",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "pnpm-workspace.yaml",
];
const manual = { status: "manual" };
const fail = (message) => {
  throw new UserError(message);
};
const exists = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function generated(design) {
  const database = design.nodeDatabase;
  if (
    design.runtime !== "node" ||
    !["sqlite", "postgres", "mysql", "mongodb"].includes(database) ||
    !/^[A-Za-z][\w.-]*$/.test(design.name)
  )
    return;
  const sql = database !== "mongodb";
  const template = fs.readFileSync(path.join(__dirname, "../templates/project/package.json.ejs"), "utf8");
  const pkg = JSON.parse(ejs.render(template, { sql, database, projectName: design.name }));
  if (design.modules.some((m) => m.domain === "iam" && m.name === "users")) {
    Object.assign(pkg.dependencies, accountDependencies);
    if (sql) pkg.kimepop.iam = "local";
  }
  return pkg;
}

function resolves(root, names) {
  // Only resolve the generator's own package names. Do not import their code
  // while reading setup, or include an installation path in the response.
  const local = createRequire(path.join(root, "src/index.js"));
  return names.every((name) => {
    try {
      local.resolve(name);
      return true;
    } catch {
      return false;
    }
  });
}

function inspect({ root, deployment, stateDir }, design) {
  if (deployment || design.runtime !== "node") return;
  try {
    const manifest = generated(design);
    if (!manifest) return manual;
    const file = path.join(root, "package.json");
    const stat = exists(file);
    if (!stat?.isFile() || stat.size > 256 * 1024) return manual;
    if (resolves(root, Object.keys(manifest.dependencies))) return { status: "ready" };
    // Publication requires an exclusive hard link and a directory rename.
    if (fs.statSync(root).dev !== fs.statSync(stateDir).dev) return manual;
    const source = fs.readFileSync(file);
    if (
      !isDeepStrictEqual(JSON.parse(source), manifest) ||
      blocked.some((name) => exists(path.join(root, name)))
    )
      return manual;
    const packages = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).sort();
    return {
      status: "missing",
      count: packages.length,
      packages,
      review: digest(source),
      native: design.nodeDatabase === "sqlite",
    };
  } catch {
    return manual;
  }
}

function check(ctx, design, d) {
  const plan = inspect(ctx, design);
  const allowed = ["action", "id", "confirmed", "prepared", "revision", "version", "review"];
  if (
    plan?.status !== "missing" ||
    d.confirmed !== true ||
    Object.keys(d).some((k) => !allowed.includes(k)) ||
    d.review !== plan.review
  )
    fail("Review the saved project and its missing dependencies before installing.");
  return plan;
}

function command(stage) {
  // Private config and cache keep account, registry and application secrets
  // outside the install. PATH is the operator's toolchain, never the service's.
  const env = {
    HOME: stage,
    USERPROFILE: stage,
    TMPDIR: stage,
    TEMP: stage,
    TMP: stage,
    CI: "true",
    PATH: [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter),
    npm_config_userconfig: path.join(stage, "user.conf"),
    npm_config_globalconfig: path.join(stage, "global.conf"),
    npm_config_cache: path.join(stage, "cache"),
    npm_config_registry: "https://registry.npmjs.org/",
    npm_config_fetch_retries: "1",
    npm_config_fetch_timeout: "30000",
    npm_config_update_notifier: "false",
  };
  if (process.platform === "win32") {
    env.SystemRoot = process.env.SystemRoot;
    return {
      env,
      executable: process.execPath,
      prefix: [path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")],
    };
  }
  return { env, executable: "npm", prefix: [] };
}

function publish(stage, root) {
  const lock = path.join(stage, "package-lock.json");
  const destination = path.join(root, "package-lock.json");
  const modules = path.join(root, "node_modules");
  const own = fs.lstatSync(lock);
  // Publish the new lock exclusively. No copy-over fallback on filesystems
  // where the private staging directory cannot be renamed into this project.
  fs.linkSync(lock, destination);
  try {
    if (exists(modules)) fail("The dependency folder changed. Check the project before continuing.");
    fs.renameSync(path.join(stage, "node_modules"), modules);
  } catch (error) {
    const file = exists(destination);
    if (file && file.ino === own.ino && file.dev === own.dev) fs.unlinkSync(destination);
    throw error;
  }
}

async function install(ctx, design, d, signal) {
  const { root, stateDir, read } = ctx;
  const plan = check(ctx, design, d);
  const stage = fs.mkdtempSync(path.join(stateDir, "install-"));
  let cleanupPending = false;
  try {
    const { env, executable, prefix } = command(stage);
    const settings = { cwd: stage, env, signal, limit: 180000 };
    fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify(generated(design)), {
      flag: "wx",
      mode: 0o600,
    });
    await tool(
      executable,
      [
        ...prefix,
        "install",
        "--ignore-scripts",
        "--no-fund",
        "--no-audit",
        "--include=dev",
        "--workspaces=false",
        "--package-lock=true",
      ],
      settings,
    );
    if (plan.native) {
      // The SQLite adapter is the sole dependency requiring a local build.
      // Only this named build is authorized in the review, never app hooks.
      await tool(
        executable,
        [...prefix, "rebuild", "better-sqlite3", "--no-audit", "--no-fund", "--workspaces=false"],
        settings,
      );
      await tool(process.execPath, ["-e", "require('better-sqlite3')(':memory:').close()"], settings);
    }
    const lock = exists(path.join(stage, "package-lock.json"));
    if (
      !lock?.isFile() ||
      lock.size > 16 << 20 ||
      !fs.lstatSync(path.join(stage, "node_modules")).isDirectory() ||
      !resolves(stage, plan.packages)
    )
      fail("Package checks failed. Review the service dependencies and try again.");
    if (signal.aborted || read().revision !== d.revision)
      fail("The saved service changed. Review setup again.");
    check(ctx, design, d);
    publish(stage, root);
  } catch (error) {
    if (error instanceof UserError) throw error;
    fail(
      "Installation failed. Check npm, network access, local build tools and folder permissions. You can also install from the service folder.",
    );
  } finally {
    try {
      fs.rmSync(stage, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      // A cleanup warning must not turn a committed install into a failure,
      // or obscure the actual cause of a rejected install.
      cleanupPending = true;
    }
  }
  return { cleanupPending };
}

module.exports = { inspect, check, install };
