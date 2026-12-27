const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createRequire } = require("node:module");
const { resolveProject, UserError } = require("../utils/project");

// Like the GUI, running these commands requires a trusted generated service.
// Package scripts are checked as declarations, never evaluated. Only Node and
// these fixed argument lists are launched, with no npm hooks or shell.
const scripts = { start: "node src/index.js", dev: "nodemon src/index.js", test: "jest --runInBand" };
const jest = "node_modules/jest/bin/jest.js";
const linked = "integrations/client.test.cjs";
const install = "Install this service's dependencies first (npm ci with a lockfile, otherwise npm install).";
const generated =
  "Use a generated Node.js service with its stock entry points. Review kimepop upgrade --dry-run for older projects.";

function regular(root, name, directory = false) {
  const parts = name.split("/");
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = path.join(parent, part);
    if (!fs.lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) return false;
  }
  const info = fs.lstatSync(path.join(parent, parts.at(-1)), { throwIfNoEntry: false });
  return directory ? info?.isDirectory() : info?.isFile() && info.nlink === 1 && info.size <= 1 << 20;
}

function stock(root, name, expected, message = generated) {
  if (
    !regular(root, name) ||
    fs.readFileSync(path.join(root, name), "utf8").replace(/\r\n/g, "\n") !== expected.replace(/\r\n/g, "\n")
  )
    throw new UserError(message);
}

function dependencies(root, pkg, cmd) {
  // Intentionally require local packages even when an enclosing workspace or
  // NODE_PATH would otherwise mask an incomplete install. Never load them here.
  const names = new Set(["dotenv", "express", "mongoose", ...Object.keys(pkg.dependencies ?? {})]);
  const fromService = createRequire(path.join(root, "src", "index.js"));
  for (const name of names) {
    if (!/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name)) throw new UserError(install);
    try {
      // Resolve both sides so an explicit package-manager link is allowed,
      // while a stray manifest cannot select a different package upstream.
      const own = fs.realpathSync(path.join(root, "node_modules", name));
      if (!fs.statSync(path.join(own, "package.json")).isFile()) throw Error();
      const entry = fs.realpathSync(fromService.resolve(name));
      const relative = path.relative(own, entry);
      if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep))
        throw Error();
    } catch (error) {
      // A subpath-only export blocks upward fallback itself. Such packages
      // need not expose a default CommonJS entry to the application.
      if (error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw new UserError(install);
    }
  }
  if (cmd === "test" && !regular(root, jest)) throw new UserError(install);
}

function checkEnvironment(root, cmd) {
  if (cmd === "serve") return;
  const file = path.join(root, ".env");
  let local = {};
  if (fs.lstatSync(file, { throwIfNoEntry: false })) {
    if (!regular(root, ".env")) throw new UserError("Check the service's local .env file.");
    local = require("dotenv").parse(fs.readFileSync(file));
  }
  const value = (key) => process.env[key] ?? local[key];
  const profile = value("NODE_ENV") || "development";
  if (cmd === "test" && profile === "production")
    throw new UserError("Choose a separate test environment, outside production.");
  if (
    cmd === "dev" &&
    (profile !== "development" ||
      (value("AUTH_MODE") || "dev") !== "dev" ||
      value("KIMEPOP_TENANT_MODE") !== undefined ||
      value("OIDC_DISCOVERY") === "true")
  )
    throw new UserError(
      "Reload requires local development with dev authentication. Use kimepop serve to keep the selected profile.",
    );
}

function plan(root, cmd, dry) {
  try {
    if (
      !regular(root, "src/modules", true) ||
      !regular(root, "src/core", true) ||
      !regular(root, "kimepop.config.js") ||
      !regular(root, "package.json")
    )
      throw new UserError(generated);
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const script = cmd === "serve" ? "start" : cmd;
    if (pkg.type !== "commonjs" || pkg.scripts?.[script] !== scripts[script]) throw new UserError(generated);
    const file = cmd === "test" ? "jest.config.js" : "src/index.js";
    stock(root, file, fs.readFileSync(path.join(__dirname, "../templates/project", file + ".ejs"), "utf8"));
    const jobs = cmd === "test" ? [[jest, "--config", "jest.config.js", "--runInBand", "--ci"]] : [[file]];
    if (cmd === "test" && require("../gui/operation-tests").hasBindings(root, false)) {
      const expected = fs.readFileSync(
        path.join(__dirname, "../templates/integrations/client.test.cjs.tmpl"),
        "utf8",
      );
      if (typeof pkg.name !== "string" || !/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(pkg.name))
        throw new UserError(generated);
      stock(
        root,
        linked,
        expected.replace("{{service}}", pkg.name),
        "Review the generated service link integration tests before running this command.",
      );
      jobs.push(["--test", linked]);
    }
    if (!dry) {
      checkEnvironment(root, cmd);
      dependencies(root, pkg, cmd);
    }
    return jobs;
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(generated);
  }
}

async function run(root, cmd) {
  let child,
    watcher,
    timer,
    watchingError,
    reload = false,
    stopping = false;
  const stop = (signal) => {
    stopping = true;
    child?.kill(signal);
  };
  const interrupt = () => stop("SIGINT"),
    terminate = () => stop("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    let jobs = plan(root, cmd, false);
    const env = cmd === "test" ? { ...process.env, NODE_ENV: "test" } : process.env;
    if (cmd === "dev") {
      // Watch source only. Do not load nodemon config or shell-based exec hooks.
      watcher = fs.watch(path.join(root, "src"), { recursive: true }, (_, name) => {
        if (stopping || !name?.endsWith(".js")) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (stopping || reload) return;
          reload = true;
          child?.kill("SIGTERM");
        }, 200);
      });
      watcher.on("error", () => {
        watchingError = true;
        terminate();
      });
    }
    let index = 0;
    while (!stopping) {
      child = spawn(process.execPath, jobs[index], { cwd: root, stdio: "inherit", env });
      const [code, signal] = await once(child, "exit");
      child = undefined;
      if (watchingError) throw new UserError("Cannot watch this service. Check access to src and restart.");
      // A reload can catch startup before the child's shutdown hook attaches.
      // Relay all other child failures and signals to the invoking process.
      if (signal && !(reload && !stopping && signal === "SIGTERM")) return signal;
      if (code !== null && code !== 0) {
        process.exitCode = code;
        return;
      }
      if (stopping) return;
      if (!reload && ++index === jobs.length) return;
      reload = false;
      // Never reuse a stale entry point after an edit or an authored test.
      jobs = plan(root, cmd, false);
      if (!jobs[index]) throw new UserError("The service link tests changed. Review the project again.");
    }
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError("Unable to launch the generated service command. Check permissions and dependencies.");
  } finally {
    clearTimeout(timer);
    watcher?.close();
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}

module.exports = async function localTools(cmd, { dryRun }) {
  if (!["serve", "dev", "test"].includes(cmd)) throw new UserError("Choose serve, dev or test.");
  const { root } = resolveProject();
  // Running from a module is valid. Never cross an incomplete service or
  // nested package and launch the enclosing project's server or tests.
  for (let dir = path.resolve(); dir !== root; dir = path.dirname(dir)) {
    if (
      ["kimepop.config.js", "kimepop.json", "package.json"].some((name) =>
        fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false }),
      )
    )
      throw new UserError("Open the intended generated service directory before running this command.");
  }
  if (dryRun) {
    for (const args of plan(root, cmd, true))
      console.log((cmd === "dev" ? "Watch src and reload • " : "") + "node " + args.join(" "));
    return;
  }
  const signal = await run(root, cmd);
  if (signal) process.kill(process.pid, signal);
};

// The desktop runner supplies its own process supervisor and loopback address.
// Share the CLI's project, entry point, local package and dev profile checks.
module.exports.checkDevelopment = (root) => plan(root, "dev", false);
