const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
module.exports = function consoleSession(root, cli, read, deployment) {
  // This identity belongs to the trusted project session, never the request.
  const operator = Symbol("local console session");
  let operations, admin, db, settings, tenantOperations;
  let comparison;
  function directory() {
    const stateDir = path.join(
      process.env.KIMEPOP_GUI_HOME || path.join(os.homedir(), ".kimepop", "console"),
      createHash("sha256").update(root).digest("hex"),
    );
    fs.mkdirSync(stateDir, { mode: 0o700, recursive: true });
    const stat = fs.lstatSync(stateDir);
    if (!stat.isDirectory() || (process.platform !== "win32" && stat.mode & 0o077))
      throw new UserError("Use a private local configuration directory.");
    return deployment ? require("./tenant-deployments").directory(stateDir, deployment.id) : stateDir;
  }
  function localContext() {
    const stateDir = directory();
    const busy = () => !!operations?.busy?.() || require("./migration-history")(stateDir).busy();
    const context = { root, cli, read, stateDir, busy, deployment };
    settings ??= require("./settings")(context);
    return { ...context, settings };
  }
  function context() {
    const context = localContext();
    const { stateDir } = context;
    operations ??= require("./operations")({ ...context, env: settings.env, settings });
    operations.observeOperator(operator);
    const ctx = {
      ...context,
      env: settings.env,
      settings,
      comparison(source, revision) {
        if (comparison && (comparison.revision !== source || comparison.settings !== revision)) comparison = null;
        if (comparison && comparison.databaseKey !== undefined) {
          try {
            if (comparison.databaseKey !== require("./database").localDatabaseKey(root, read().design, settings.migrationEnvironment))
              comparison = null;
          } catch {
            comparison = null;
          }
        }
        if (!comparison) return {};
        const expired = Date.now() - Date.parse(comparison.at) > 5 * 60 * 1000;
        return {
          comparison: expired ? "stale" : comparison.state,
          comparedAt: comparison.at,
          ...(comparison.permission && !expired && { apply: comparison.permission }),
        };
      },
      fileBody: operations.fileBody,
      archiveSource: operations.archiveSource,
      recoverEvents: operations.recoverEvents,
      bindIssuer: operations.bindIssuer,
      origin: () => operations?.origin() || null,
      readOpenAPI: operations.readOpenAPI,
      hasSwagger: (origin) => {
        const server = operations.managedServer();
        return server.status === "Running" && server.origin === origin && server.swagger === true;
      },
    };
    admin ??= require("./admin")(ctx);
    return ctx;
  }
  async function verifyDeployment() {
    if (!deployment) return;
    const ctx = context();
    await require("./tenant-storage").verify(deployment, ctx.env(), ctx.stateDir);
  }
  return {
    directory,
    verifyDeployment,
    deadlineRemoval(revision, names, expected, consume) {
      context();
      return operations.deadlineRemoval(revision, names, expected, consume);
    },
    workspaceRunIds: () => operations?.workspaceRunIds() || new Set(),
    // A source restore cannot start an operations context just to check its
    // lease. It may belong to another session for the same selected folder.
    sourceBusy() {
      const dir = directory();
      const worker = require("./operation-worker");
      return require("./migration-history")(dir).busy() ||
        (operations ? operations.busy() : worker.alive(worker.ownerOf(path.join(dir, "operations.lock"))));
    },
    // A workspace summary must not start a worker, load settings, or hand
    // account or connection data back to the parent service list.
    managedServer(revision) {
      const server = operations?.managedServer();
      if (server?.status !== "Running") return { status: server?.status ?? "Stopped" };
      // Only the managed listener can supply this observation. Reading the
      // roster must not probe targets or reuse service credentials.
      const check = server.readiness;
      const observed =
        server.revision === revision &&
        ["passed", "failed", "legacy"].includes(check?.state) &&
        Number.isSafeInteger(check.at) && check.at >= server.started && check.at <= Date.now();
      return {
        status: "Running",
        port: Number(new URL(server.origin).port),
        changed: server.revision !== revision,
        ...(observed ? { readiness: { state: check.state, at: check.at } } : {}),
      };
    },
    async verifyDeploymentSchema() {
      if (!deployment) throw new UserError("Select an isolated deployment.");
      await verifyDeployment();
      await require("./operation-runtime").tool(cli[0], [...cli.slice(1), "migrate", "verify"], {
        cwd: root,
        env: context().env(),
        limit: 60000,
      });
    },
    env: () => context().env(),
    migrationEnvironment: (storageComparison = false) => {
      const { settings } = context();
      if (storageComparison && (deployment || settings.config().binding || settings.oidcStatus()))
        throw new UserError("Select an unbound project for storage comparison.");
      return settings.migrationEnvironment();
    },
    migrationHistory: () => require("./migration-history")(context().stateDir),
    observeMigration: (result) => { comparison = result; },
    migrationScope(attempt) {
      const ctx = context();
      const journal = require("./migration-history")(ctx.stateDir);
      if (operations?.busy?.() || (journal.busy() && !journal.owns(attempt))) return null;
      return ctx.settings.snapshot().revision;
    },
    async close() {
      const stopping = operations?.close();
      admin?.close?.();
      db?.close?.();
      await stopping;
    },
    async handle(route, body) {
      if (route === "oidc-profile") {
        if (deployment) throw new UserError("Open the saved service directly to review its provider.");
        return require("./oidc-provision")(localContext(), body);
      }
      if (route === "api-keys") {
        if (deployment) throw new UserError("Open the saved service directly to manage API keys.");
        return require("./api-key-operator")(localContext(), body);
      }
      const ctx = context();
      if (deployment) {
        if (
          route === "operations" &&
          (require("./operation-requests").privateAction(body) || [
            "installPackages",
            "addBundle",
            "removeBundle",
            "bindBundle",
            "toggleBundle",
            "release",
            "verifyRelease",
            "execute",
            "extension",
            "extensionTest",
            "plugin",
            "planRelease",
            "prepareApproval",
            "inspectResult",
            "inspectBundle",
            "resolveResult",
            "extensionFields",
            "extensionRender",
            "reviewRemoval",
            "reviewBinding",
            "reviewToggle",
            "reviewPackage",
          ].includes(body.action))
        )
          throw new UserError("Use the main project to manage shared code and releases.");
        if (
          route === "admin" ||
          (route === "operations" && ["start", "restart", "dispatch", "integrationHealth", "integrationStatus", "integrationDeliveries", "redriveIntegration", "integrationReceipt"].includes(body.action))
        )
          await verifyDeployment();
      }
      if (route === "archive-operator") {
        if (deployment) throw new UserError("Open the saved service directly on this computer to manage archives.");
        return require("./archive-operator")(ctx, body);
      }
      if (route === "settings") {
        if (["change-status", "cancel-change"].includes(body.action)) return settings.changes.status(body);
        return settings.changes.run(route, body, () => settings.handle(body));
      }
      if (route === "database") {
        if (body.action === "tenant-operations") {
          tenantOperations ??= require("./enterprise-transfer")({ ...ctx, serviceBusy: () => operations.busy() });
          return tenantOperations(body);
        }
        if (body.action === "setup") {
          await verifyDeployment();
          return require("./setup-status")(ctx, body, admin, operations.managedServer);
        }
        db ??= require("./database")(ctx);
        return settings.changes.run(route, body, () => db.handle(body));
      }
      if (route === "operations") {
        operations ??= require("./operations")(ctx);
        if (body.action === "projectOverview") {
          const { revision } = body;
          if (typeof revision !== "string" || Object.keys(body).length !== 2 || read().revision !== revision)
            throw new UserError("The project changed. Reopen the saved project to check its results.");
          const tests = operations.latestTests(revision);
          let migration = null;
          if (comparison) {
            const facts = ctx.comparison(revision, settings.snapshot().revision);
            if (facts.comparison) {
              migration = { state: facts.comparison, at: facts.comparedAt };
              if (facts.comparison === "compared" && Number.isSafeInteger(comparison.pending))
                migration.pending = comparison.pending;
            }
          }
          if (read().revision !== revision)
            throw new UserError("The project changed. Reopen the saved project to check its results.");
          return { revision, tests, migration };
        }
        return operations.handle(body, operator);
      }
      if (route === "admin") {
        admin ??= require("./admin")(ctx);
        return admin(body);
      }
      throw new UserError("Unknown console request.");
    },
  };
};
