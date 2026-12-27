// A local issuer remains the sole authority for temporary assignments. The
// console restricts the form to documented business operations and never
// forwards a project session or a target supplied as a path.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const { resolveRoles, grantOperations } = require("../templates/presets/iam/auth/account-policy/assignments");

const fail = (message) => {
  throw new UserError(message);
};
const id = (v) => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(v);
const date = (v) => typeof v === "string" && v.length < 40 && Number.isFinite(Date.parse(v));
const ref = (v) => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.\/-]{2,79}$/.test(v);
const fingerprint = (item) => createHash("sha256").update(JSON.stringify(item)).digest("hex");
const restricted = /^(users?|roles?|sessions?|auth|console|workflow):/i;
function catalog(root, design) {
  const file =
    design.runtime === "go"
      ? "internal/application/assignments.go"
      : "src/modules/auth/account-policy/assignments.js";
  if (!fs.existsSync(path.join(root, file))) return;
  const entries = require("./admin").catalogue(root, design, "/api/v1").grants;
  return [...new Set([...entries, ...require("../utils/consumerPermissions")(root)])]
    .filter((v) => !restricted.test(v) && /^[A-Za-z][a-zA-Z0-9_-]{0,63}:[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(v))
    .sort();
}
function applyPolicy(root, design, target, previous, input) {
  if (!Object.hasOwn(input, "temporaryRoles") && !Object.hasOwn(input, "reviewDays")) {
    if (previous?.temporaryRoles) {
      target.temporaryRoles = previous.temporaryRoles;
      target.reviewDays = previous.reviewDays || 0;
    }
    return;
  }
  const permissions = catalog(root, design);
  if (!permissions) fail("Upgrade the local IAM service before adding temporary roles.");
  if (!Object.hasOwn(input, "temporaryRoles") || !Number.isInteger(input.reviewDays))
    fail("Check the temporary roles and review interval.");
  let scopes;
  try {
    scopes = resolveRoles(input);
  } catch {
    fail(
      "Use named roles, explicit permissions and a review interval of 0–90 days. Check for inheritance cycles.",
    );
  }
  if (scopes.size) {
    for (const list of scopes.values()) {
      if (list.some((grant) => !permissions.includes(grant)))
        fail("Only current business operations can be delegated. Recheck the role permissions.");
    }
    target.temporaryRoles = input.temporaryRoles;
    target.reviewDays = input.reviewDays;
  }
}

function permissions(environment, identity) {
  if (!id(identity?.user?.userId) || !Array.isArray(identity.permissions)) return;
  const signed = new Set(identity.permissions);
  const covers = (p) => signed.has("*") || signed.has(p) || signed.has(p.split(":")[0] + ":*");
  const review = covers(grantOperations["review-access"]);
  if (!review && !covers(grantOperations.delegate)) return;
  let scopes, policy;
  try {
    policy = JSON.parse(environment.KIMEPOP_ACCOUNT_POLICY);
    scopes = resolveRoles(policy);
  } catch {
    return;
  }
  if (!scopes.size) return;
  const requestable = [...scopes.keys()].filter(
    (role) => covers(grantOperations.delegate) && scopes.get(role).every(covers),
  );
  if (!review && !requestable.length) return;
  return {
    actor: identity.user.userId,
    review,
    requestable,
    roles: Object.fromEntries([...scopes].filter(([key]) => review || requestable.includes(key))),
    approve: review && covers(grantOperations["approve-grant"]),
    revoke: review && covers(grantOperations["revoke-grant"]),
    renew: review && !!policy.reviewDays && covers(grantOperations["renew-grant"]),
    reviewDays: policy.reviewDays || 0,
  };
}
function project(item, rights) {
  if (
    !id(item?.assignmentId) ||
    !id(item.requestedBy) ||
    !id(item.role) ||
    !["approved", "pending"].includes(item.state) ||
    !date(item.from) ||
    !date(item.until) ||
    !ref(item.reason)
  )
    fail("The service returned an unrecognized temporary grant.");
  const row = {};
  for (const key of ["assignmentId", "requestedBy", "role", "state", "from", "until", "reason"])
    row[key] = item[key];
  for (const key of ["approvedBy", "reviewedBy"]) if (id(item[key])) row[key] = item[key];
  for (const key of ["approvedAt", "reviewBy", "reviewedAt"]) if (date(item[key])) row[key] = item[key];
  if (item.reviewDue === true) row.reviewDue = true;
  if (ref(item.reviewReason)) row.reviewReason = item.reviewReason;
  if (item.emergency === true) row.emergency = true;
  return { ...row, stamp: fingerprint([row, rights.roles[item.role]]) };
}
async function prepare(d, { environment, get, post, users, check }) {
  const stale = "This assignment changed. Reload temporary access before continuing.";
  const unavailable = "Sign in with permission to manage temporary access on this local issuer.";
  if (!id(d.userId) || !users) fail("Select an active user in this service.");
  const actor = await get("/auth/me");
  const rights = permissions(environment, actor);
  if (!rights) fail(unavailable);
  const target = await get(users + "/" + encodeURIComponent(d.userId));
  if (target?.userId !== d.userId || target.isArchived || target.status !== "active")
    fail("The selected user changed. Refresh the user list.");
  const body = { userId: target.userId };
  const action = d.action;
  check();
  if (action === "delegate") {
    if (
      target.userId === rights.actor ||
      !rights.requestable.includes(d.role) ||
      !ref(d.reason) ||
      !date(d.from) ||
      !date(d.until) ||
      Date.parse(d.until) <= Date.parse(d.from) ||
      Date.parse(d.until) <= Date.now() ||
      Date.parse(d.until) > Date.now() + 90 * 86400000
    )
      fail("Check the selected user, permitted role, case reference and access period.");
    Object.assign(body, { role: d.role, reason: d.reason, from: d.from, until: d.until });
  } else {
    if (!rights.review) fail(unavailable);
    const result = await post("review-access", body);
    check();
    const grants = result.body?.data?.assignments;
    if (result.status !== 200 || !Array.isArray(grants) || grants.length > 64)
      fail("Could not review temporary access. Check your permissions and active session.");
    const rows = grants.map((item) => project(item, rights));
    if (action === "review-access") return { assignments: rows, userId: d.userId };
    const row = rows.find((r) => r.assignmentId === d.assignmentId);
    if (!row || row.stamp !== d.stamp) fail(stale);
    const independent = target.userId !== rights.actor && row.requestedBy !== rights.actor;
    if (
      (action === "approve-grant" && (!rights.approve || !independent || row.state !== "pending")) ||
      (action === "renew-grant" &&
        (!rights.renew || !independent || row.state !== "approved" || row.emergency || !ref(d.reason))) ||
      (action === "revoke-grant" && !rights.revoke)
    )
      fail(unavailable);
    body.assignmentId = row.assignmentId;
    if (action === "renew-grant") body.reason = d.reason;
  }
  return async () => {
    check();
    const result = await post(action, body, d.id);
    check();
    if (result.status === 200 && !id(result.body?.data?.assignmentId))
      fail("The service did not return a grant identifier. Recheck temporary access.");
    return { status: result.status, duration: result.duration };
  };
}
module.exports = { grantOperations, catalog, applyPolicy, permissions, prepare };
