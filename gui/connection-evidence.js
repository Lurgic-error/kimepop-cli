// A connection check belongs to this private workspace session, profile,
// exact effective settings and source revision. It never authorizes a write.
const { randomUUID } = require("node:crypto");
const { lstatSync } = require("node:fs");
const { UserError } = require("../utils/project");
const lifetime = 5 * 60 * 1000;
const changed = "The profile or source changed. Reload and test the selected profile again.";

// Private session metadata only. The selected path can remain the same
// across a restore. Reads and writes to the original file leave its key intact.
function fileKey(config) {
  if (!config?.file) return;
  try {
    const stat = lstatSync(config.file, { bigint: true, throwIfNoEntry: false });
    if (!stat) return "missing";
    if (stat.isFile()) return [stat.dev, stat.ino, stat.birthtimeNs].join("/");
  } catch {
    // Connection errors have their own sanitized messages.
  }
  return null;
}

function failure(error) {
  const code = String(error?.code ?? "");
  if (code.startsWith("28") || code === "ER_ACCESS_DENIED_ERROR" || code === "18")
    return ["authentication", "Sign-in failed. Check the account and credential in the connection settings."];
  if (code === "42501" || code === "ER_DBACCESS_DENIED_ERROR" || code === "13")
    return ["restricted", "Insufficient permission. Check database access with its administrator."];
  if (code === "3D000" || code === "ER_BAD_DB_ERROR" || code === "ENOENT")
    return ["missing", "The database was not found. Check the selected database and profile."];
  if (/^(?:ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|ECONNRESET|EAI_AGAIN)$/.test(code))
    return ["unreachable", "Database unreachable. Check the host, port and network, then test again."];
  return ["failed", "Could not connect. Check driver, network, TLS and account settings."];
}
module.exports = function evidence({ settings, read }) {
  let last;
  function snapshot({ revision, source, active, config }) {
    const bare = {
      state: config ? "untested" : "unconfigured",
      profile: active,
      comparison: "unchecked", read: "unchecked", apply: "unchecked",
      ...(config ? { database: config.database } : {}),
    };
    if (!last || !config || last.revision !== revision || last.active !== active ||
        last.key !== fileKey(config)) {
      last = null;
      return bare;
    }
    if (last.source !== source || Date.now() - last.at > lifetime)
      last.result = { state: "stale" };
    return { ...bare, ...last.result };
  }
  function current(ctx) {
    if (settings.snapshot().revision !== ctx.revision || read().revision !== ctx.source)
      throw new UserError(changed);
  }
  async function test(ctx, selected, check) {
    const result = selected ? snapshot(ctx) : {};
    const attempt = { ...ctx, config: undefined, key: fileKey(ctx.config), at: Date.now(), result: { state: "testing" } };
    if (selected) last = attempt;
    const save = (value) => {
      current(ctx);
      if (fileKey(ctx.config) !== attempt.key || (value.state === "reachable" && attempt.key === null)) {
        if (last === attempt) last = null;
        throw new UserError(changed);
      }
      if (selected) {
        if (last !== attempt) throw new UserError(changed);
        attempt.result = value;
        attempt.at = Date.now();
      }
      return value;
    };
    if (!ctx.config) {
      save({ state: "unconfigured" });
      throw new UserError("Configure a connection for this project, or prepare an offline revision.");
    }
    let privileges;
    try {
      privileges = await check();
    } catch (error) {
      const [reason, message] = failure(error);
      save({ state: "failed", reason, ...(result.testedAt && { testedAt: result.testedAt }) });
      throw new UserError(message);
    }
    return save({
      state: "reachable", profile: ctx.active, database: ctx.config.database,
      testedAt: new Date().toISOString(), comparison: "unchecked",
      read: "unchecked", apply: "unchecked", ...privileges,
      ...(selected && { proof: randomUUID() }),
    });
  }
  function check(ctx, proof) {
    const observation = snapshot(ctx);
    if (!proof || observation.state !== "reachable" || observation.proof !== proof)
      throw new UserError("Test the selected profile before inspecting this database.");
    if (observation.read !== "available")
      throw new UserError("This database account needs read permission on the project tables.");
  }
  return { snapshot, current, test, check };
};
module.exports.failure = failure;
module.exports.fileKey = fileKey;
