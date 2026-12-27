// An explicit, live operator grant for a single local development process.
// Never recover the grant from a run log. A watcher only queues work. Launches
// go through the normal operations lease, run history and readiness checks.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");

const invalid = () =>
  new UserError(
    "Reload requires a standalone generated Node.js service with local dependencies, development settings and dev authentication.",
  );
const changed = () =>
  new UserError(
    "The reviewed service or its settings changed. Reopen the saved project before starting with reload.",
  );

module.exports = function developmentReload({ root, read, settings, deployment }) {
  let watcher,
    consent,
    due,
    paused,
    count = 0;
  function profile(project) {
    if (
      deployment ||
      project.membership ||
      project.deployment ||
      project.design.runtime !== "node" ||
      project.design.enterprise ||
      project.design.modules.some((m) => m.domain === "iam") ||
      !settings?.serverEnvironment
    )
      throw invalid();
    const env = settings.serverEnvironment();
    if (
      (env.NODE_ENV || "development") !== "development" ||
      (env.APP_ENV || "development") !== "development" ||
      (env.AUTH_MODE || "dev") !== "dev" ||
      env.KIMEPOP_TENANT_MODE !== undefined ||
      env.KIMEPOP_IAM_ORIGIN ||
      env.KIMEPOP_ACCOUNT_POLICY ||
      env.OIDC_DISCOVERY === "true" ||
      settings.oidcStatus?.()
    )
      throw invalid();
    require("../commands/localTools").checkDevelopment(root);
    return env;
  }
  // Keep only an in-memory fingerprint. A JavaScript edit cannot extend this
  // grant to another directory, profile, entry point or dependency manifest.
  function scope(project) {
    const env = profile(project);
    const digest = createHash("sha256");
    for (const dir of [root, path.join(root, "src")]) {
      const stat = fs.lstatSync(dir, { bigint: true });
      if (!stat.isDirectory() || fs.realpathSync(dir) !== dir) throw changed();
      digest.update(String(stat.dev) + "/" + String(stat.ino) + "/");
    }
    const local = path.join(root, ".env");
    if (fs.lstatSync(local, { throwIfNoEntry: false })) digest.update(fs.readFileSync(local));
    digest.update(JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b))));
    for (const [name, file] of require("./project").sourceFiles(root)) {
      if (name.startsWith("src/") && name.endsWith(".js") && name !== "src/index.js") continue;
      digest.update(JSON.stringify([name, file.mode, file.data.length])).update(file.data);
    }
    if (read().revision !== project.revision) throw changed();
    return digest.digest("hex");
  }
  function stop() {
    watcher?.close();
    watcher = consent = due = paused = undefined;
    count = 0;
  }
  function pause(reason = "source") {
    if (!watcher) return;
    watcher.close();
    watcher = consent = due = undefined;
    paused = reason;
  }
  function check(project, expected) {
    try {
      const value = scope(project);
      if (expected !== undefined && value !== expected) throw changed();
      return value;
    } catch (error) {
      throw error instanceof UserError ? error : invalid();
    }
  }
  function begin(grant) {
    stop();
    const handle = fs.watch(path.join(root, "src"), { recursive: true, persistent: false }, (_, name) => {
      if (watcher === handle && name?.endsWith(".js")) due = Date.now() + 450;
    });
    watcher = handle;
    consent = grant;
    handle.on("error", () => {
      if (watcher === handle) pause("access");
    });
  }
  function verify(revision) {
    if (!watcher || !consent) throw changed();
    const project = read();
    if (project.revision !== revision) throw changed();
    check(project, consent);
  }
  function take(server) {
    if (!due || due > Date.now() || !watcher || server.status !== "Running") return;
    due = undefined;
    const project = read();
    if (project.revision === server.revision) return;
    check(project, consent);
    return project;
  }
  function status(project) {
    if (watcher) return { state: "watching", count };
    if (project) {
      try {
        profile(project);
        return { state: "available", revision: project.revision, ...(paused && { reason: paused }) };
      } catch {
        /* Ordinary launch remains available under its existing policy. */
      }
    }
    if (paused) return { state: "paused", count, reason: paused };
  }
  return {
    check,
    begin,
    verify,
    take,
    pause,
    stop,
    status,
    ready: () => !!watcher && !!due && due <= Date.now(),
    completed: () => {
      if (watcher) count++;
    },
  };
};
