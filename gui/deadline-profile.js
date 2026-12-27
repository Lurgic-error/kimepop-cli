// The profile is provisioned by the host operator, outside the service.
// Only a reviewed request for this directory, revision and database can
// launch the worker with these values. The API and build never receive them.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, createHmac, randomBytes } = require("node:crypto");
const { isDeepStrictEqual: same } = require("node:util");
const { configure } = require("../templates/core/jobs/deadline-notices");
const { UserError } = require("../utils/project");
const sealKey = randomBytes(32);
const fields = new Set(["KIMEPOP_DEADLINE_URL", "KIMEPOP_DEADLINE_KEY", "KIMEPOP_DEADLINE_CA"]);
const timerFields = new Set(["KIMEPOP_EXPIRY_URL", "KIMEPOP_EXPIRY_CA"]);
const timers = new Map();
// Consume only the operator's service-specific variables, before any
// project processes start. Never expose these through a settings lookup.
function capture(host) {
  for (const key of Object.keys(host)) {
    if (!/^KIMEPOP_GUI_EXPIRY_TOKEN_[A-F0-9]{64}$/.test(key)) continue;
    const value = host[key];
    delete host[key];
    if (value && value.length <= 8192) timers.set(key,value);
    else timers.delete(key);
  }
}
const approved = new WeakMap();
const bad = () => { throw new UserError("Review the private gateway profile before enabling notices."); };
const own = stat => process.platform === "win32" || stat.uid === process.getuid() && !(stat.mode & 0o077);
function outside(root, raw) {
  if (!path.isAbsolute(raw)) bad();
  const real = fs.realpathSync(raw);
  if (real === root || real.startsWith(root + path.sep)) bad();
  return real;
}
function inspect(root, design, revision, target, env) {
  const real = fs.realpathSync(root);
  const service = createHash("sha256").update(real).digest("hex");
  const expected = {
    service, name: design.name, database: target.driver, runtime: design.runtime,
    binding: target.binding, revision,
  };
  const timer = design.modules.find(m => m.behavior?.schedule?.expireFrom);
  const tokenName = "KIMEPOP_GUI_EXPIRY_TOKEN_" + service.toUpperCase();
  const template = { ...expected, environment: timer ? { KIMEPOP_EXPIRY_URL:"", KIMEPOP_EXPIRY_CA:"" }
    : { KIMEPOP_DEADLINE_URL: "", KIMEPOP_DEADLINE_KEY: "" } };
  const details = { template,...(timer && { tokenName }) };
  try {
    const directory = process.env.KIMEPOP_GUI_DEADLINE_DIR;
    const folder = fs.lstatSync(directory);
    if (!folder.isDirectory() || !own(folder)) bad();
    const file = path.join(outside(real, directory), service + ".json");
    const info = fs.lstatSync(file);
    if (!info.isFile() || !own(info) || info.nlink !== 1 || info.size > 16384) bad();
    const raw = fs.readFileSync(file);
    const { environment, ...profile } = JSON.parse(raw);
    const allowed = timer ? timerFields : fields;
    if (!same(expected, profile) || !environment || typeof environment !== "object" ||
        Object.entries(environment).some(([k, v]) => !allowed.has(k) || typeof v !== "string" || v.includes("\0")))
      bad();
    if (timer || environment.KIMEPOP_DEADLINE_CA !== undefined) {
      const file = timer ? environment.KIMEPOP_EXPIRY_CA : environment.KIMEPOP_DEADLINE_CA;
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1) bad();
      outside(real, file);
    }
    if (timer) {
      if (env?.AUTH_MODE !== "jwt" || env.OIDC_DISCOVERY === "true" || env.KIMEPOP_ACCOUNT_POLICY ||
          env.KIMEPOP_IAM_ORIGIN || env.KIMEPOP_CONSOLE_IAM) bad();
      environment.KIMEPOP_EXPIRY_TOKEN = timers.get(tokenName);
    }
    const { ca, url, until } = timer
      ? require("../templates/core/jobs/expiry").credentials(environment,
        {key:timer.name,schedule:timer.behavior.schedule},
        timer.behavior.basePath || require("../templates/core/utils/inflection").normalizeEntityName(timer.name,timer).kebabPlural)
      : configure(environment);
    // Keep the ephemeral comparison value off disk and out of responses.
    // Replacing even a CA or key requires another explicit confirmation.
    const seal = createHmac("sha256", sealKey).update(raw).update("\0").update(ca || "")
      .update("\0").update(environment.KIMEPOP_EXPIRY_TOKEN || "").digest("hex");
    return { seal, environment, ca, summary: { configured: true, ...details, host: url.host, ...(timer && {until}) } };
  } catch {
    // A missing or invalid profile must not hide access to status or cancel.
    return { summary: { configured: false, ...details } };
  }
}
const seals = new WeakMap();
function summary(root, design, revision, target, env) {
  const profile = inspect(root, design, revision, target, env);
  seals.set(profile.summary, profile.seal);
  return profile.summary;
}
const seal = plan => seals.get(plan?.notice || plan?.expiry);
function approve(command, plan) {
  if (plan.notice && !seal(plan)) bad();
  if (plan.expiry && !seal(plan))
    throw new UserError("Review the private expiry profile and current service credential before running this timer.");
  approved.set(command, seal(plan));
}
function environment(command, ctx, plan, directory) {
  if (!plan?.notice && !plan?.expiry) return {};
  const { design, revision } = ctx.read();
  const current = inspect(ctx.root, design, revision, plan, ctx.env());
  if (!current.seal || approved.get(command) !== current.seal) bad();
  const env = { ...current.environment };
  if (current.ca) {
    // Pass the exact inspected certificate bytes to this process, even if
    // the operator replaces the profile while the worker is running.
    const key = plan.expiry ? "KIMEPOP_EXPIRY_CA" : "KIMEPOP_DEADLINE_CA";
    env[key] = path.join(directory, "worker-ca.pem");
    fs.writeFileSync(env[key], current.ca, { flag: "wx", mode: 0o600 });
  }
  return env;
}
module.exports = { summary, seal, approve, authorization: command => approved.get(command), environment, capture };
