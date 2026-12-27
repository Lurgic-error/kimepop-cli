const fs = require("node:fs");
const path = require("node:path");
const { UserError } = require("../utils/project");

const fields = new Set(["perUser", "perEndpoint", "perTenant"]);

function valid(limits) {
  return (
    limits &&
    typeof limits === "object" &&
    !Array.isArray(limits) &&
    Object.entries(limits).every(
      ([key, value]) => fields.has(key) && Number.isSafeInteger(value) && value > 0 && value <= 2 ** 30,
    )
  );
}

// Inspect generated files without loading any source from a project.
function supports(root, runtime) {
  function has(file, markers) {
    try {
      const full = path.join(fs.realpathSync(root), file);
      if (fs.realpathSync(full) !== full) return false;
      const info = fs.lstatSync(full);
      if (!info.isFile() || info.size > 1024 * 1024) return false;
      const text = fs.readFileSync(full, "utf8");
      return markers.every((marker) => text.includes(marker));
    } catch {
      return false;
    }
  }
  if (runtime === "go")
    return has("internal/core/traffic.go", ["KIMEPOP_TRAFFIC_POLICY", "ReserveRequests(", "PerEndpoint"]);
  return (
    runtime === "node" &&
    has("src/core/db/requestLimits.js", ["KIMEPOP_TRAFFIC_POLICY", "perEndpoint", "RATE_LIMITED"]) &&
    has("src/core/builders/buildMakeRoutes.js", ["limits(rule.method, path)", "limits(action.method, path)"])
  );
}

function describe(root, runtime, config, inherited) {
  const local = config.requestLimits;
  if (local !== undefined && !valid(local))
    throw new UserError("Restore the saved API request limits before continuing.");
  const external = !!inherited.KIMEPOP_TRAFFIC_POLICY;
  const source = !supports(root, runtime)
    ? "upgrade"
    : external
      ? local
        ? "conflict"
        : "external"
      : local
        ? "local"
        : "available";
  return { source, limits: local || {} };
}

function check(source) {
  if (source === "upgrade")
    throw new UserError("Upgrade this service before configuring API request limits.");
  if (source === "external" || source === "conflict")
    throw new UserError(
      "Reconcile the launch policy and saved API request limits before starting this service.",
    );
}

function update(root, runtime, config, inherited, limits) {
  if (!valid(limits))
    throw new UserError("Each API request limit must be a whole number from 1 to 1,073,741,824.");
  if (!Object.keys(limits).length) {
    delete config.requestLimits;
    return;
  }
  check(describe(root, runtime, config, inherited).source);
  config.requestLimits = { ...limits };
}

module.exports = { describe, check, update };
