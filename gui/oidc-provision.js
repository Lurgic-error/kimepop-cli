// The host operator stages a validated, service-specific profile in a private
// directory. Neither the path nor its contents are supplied by the browser.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { UserError } = require("../utils/project");
const { digest, readJSON, writeJSON } = require("./settings");
const { exclusive } = require("./operation-backups");
const operator = require("./oidc-access");
const { template, writeNew } = require("../commands/oidcProfile");

function reject(message = "Review the local profile again before installing it.") {
  throw new UserError(message);
}
function exact(body, other) {
  const fields = other ? ["action", other] : ["action"];
  if (Object.keys(body).length !== fields.length || fields.some((k) => typeof body[k] !== "string")) reject();
}
const present = (file) => !!fs.lstatSync(file, { throwIfNoEntry: false });

function snapshot({ root, read, settings, deployment }) {
  const { design, membership, revision } = read();
  const current = settings.config();
  const directory = process.env.KIMEPOP_GUI_OIDC_DIR;
  if (
    deployment ||
    membership?.invalid ||
    membership?.owner ||
    current.binding ||
    current.workspaceAccess ||
    current.policy
  )
    return { state: "conflict", revision };
  const inherited = settings.base();
  const access = operator.inspect(root, design, current, deployment, inherited);
  if (access) return { state: access.public.source, revision, existing: access.scope };
  const compatibility = operator.supported(root, design);
  if (compatibility !== "supported") return { state: compatibility, revision };
  if (!directory) return { state: "unconfigured", revision };
  try {
    const target = operator.operatorFile(root, directory);
    const folder = path.join(path.dirname(target), "pending");
    const staged = present(folder) && operator.readProfile(root, design, folder);
    if (!staged) return { state: "empty", revision };
    // Use the same identity, inherited settings, assignment and runtime checks
    // as the actual service. Hold only the validated bytes for this request.
    const candidate = operator.inspect(root, design, current, deployment, inherited, staged);
    if (candidate?.public.source !== "available")
      return { state: candidate?.public.source || "invalid", revision };
    return {
      state: "pending",
      revision,
      target,
      profile: staged.data,
      binding: digest([target, candidate.scope, current, revision]),
      permissions: candidate.public.permissions,
      scope: candidate.scope,
    };
  } catch {
    return { state: "invalid", revision };
  }
}

function prepare(ctx, body) {
  const snap = snapshot(ctx);
  if (body.action === "inspect") {
    exact(body);
    return { state: snap.state, revision: snap.revision, template };
  }
  exact(body, "revision");
  if (snap.state !== "pending" || !snap.revision || snap.revision !== body.revision) reject();
  const expires = Date.now() + 5 * 60000;
  const plan = {
    nonce: randomUUID(),
    expires,
    owner: digest(ctx.root),
    binding: snap.binding,
    scope: snap.scope,
  };
  const review = digest(plan);
  // Only the salted receipt and the short list of permission names are public.
  writeJSON(path.join(ctx.stateDir, "oidc-" + review + ".json"), { plan, state: "ready" });
  return { review, expires, permissions: snap.permissions };
}

function finish(ctx, body) {
  exact(body, "review");
  const { review, action } = body;
  if (!/^[0-9a-f]{64}$/.test(review)) reject();
  const file = path.join(ctx.stateDir, "oidc-" + review + ".json");
  const saved = readJSON(file);
  const plan = saved?.plan;
  if (!plan || digest(plan) !== review || plan.owner !== digest(ctx.root)) reject();
  const snap = snapshot(ctx);
  const close = (state) => {
    if (saved.state !== state) writeJSON(file, { plan, state });
    if (action === "apply" && state !== "installed") reject();
    return { review, state };
  };
  if (saved.state === "installed" || saved.state === "sending") {
    return close(snap.existing === plan.scope ? "installed" : "changed");
  }
  if (saved.state !== "ready") return close(saved.state);
  if (Date.now() >= plan.expires) return close("expired");
  if (snap.state !== "pending" || snap.binding !== plan.binding) return close("changed");
  // A status request that wins the lock cancels a delayed submission.
  if (action === "check") return close("withdrawn");
  if (ctx.busy()) reject("Stop the running service and finish active jobs before installing the profile.");
  const journal = require("./activity")(ctx.stateDir, ctx.root);
  const event = {
    id: plan.nonce,
    action: "oidc-profile",
    description: "Install local OpenID Connect profile",
  };
  writeJSON(file, { plan, state: "sending" });
  journal.append({ ...event, state: "pending" });
  let published = false;
  try {
    // Exactly the same no-clobber publication used by oidc-profile --install.
    writeNew(snap.target, snap.profile);
    published = true;
    return close("installed");
  } finally {
    journal.append({ ...event, state: published ? "complete" : "failed", ...(published && { status: 200 }) });
  }
}

module.exports = async function provision(ctx, body) {
  try {
    if (body?.action === "inspect" || body?.action === "review") return prepare(ctx, body);
    if (body?.action !== "apply" && body?.action !== "check") reject();
    return await exclusive(ctx.stateDir, () => finish(ctx, body));
  } catch (err) {
    if (err instanceof UserError) throw err;
    reject("Could not verify the local profile. Check its status and the private operator directory.");
  }
};
