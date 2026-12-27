// Use the installed generator's scope, never a project's code, database,
// request context or identity provider. No credential or token is involved.
const { isDeepStrictEqual } = require("node:util");
const { UserError } = require("../utils/project");
const { bindScope } = require("../templates/core/db/recordScope");
const { AuthorizationError } = require("../templates/core/builders/errors/types");

function facts(text = "{}") {
  try {
    if (Buffer.byteLength(text) > 65536) throw Error();
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error();
    // Match the Go JSON reader's key uniqueness and nesting checks, including
    // escaped names. Never echo parser diagnostics or the supplied facts.
    const stack = [];
    for (const [token, suffix] of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}\[\]]/gu)) {
      if (token === "{" || token === "[") {
        if (stack.length >= 100) throw Error();
        stack.push(new Set());
      } else if (token === "}" || token === "]") stack.pop();
      else if (suffix) {
        const key = JSON.parse(token.slice(0, -suffix.length)).toLowerCase().toUpperCase();
        if (stack.at(-1).has(key)) throw Error();
        stack.at(-1).add(key);
      }
    }
    return value;
  } catch {
    throw new UserError(
      "Use a synthetic JSON object up to 64 KiB with distinct keys and at most 100 levels.",
    );
  }
}

// Only the generated filter can reach this adapter. If a future runtime
// adds another condition, refuse to guess its effect on the candidate.
function matches(filter, key, row, actor) {
  const owner = "createdBy.userId";
  const choices = [{ [owner]: actor }];
  const ids = filter?.$and?.[0]?.$or?.[1]?.[key]?.$in;
  if (Array.isArray(ids)) choices.push({ [key]: { $in: ids } });
  const known = {
    $and: [
      { $or: choices },
      { [owner]: { $regex: "\\S" }, [key]: { $regex: "\\S" } },
      { $expr: { $and: [owner, key].map((field) => ({ $eq: [{ $type: "$" + field }, "string"] })) } },
    ],
  };
  if (!isDeepStrictEqual(filter, known)) throw Error();
  return row.createdBy.userId === actor || !!ids?.includes(row[key]);
}

function inspect(spec, options, grants) {
  const claims = facts(options.claims),
    row = facts(options.record);
  const reserved = /^(userId|actor|permissions|grants|roles|assignments|recordAuthority|workflowPrincipal)$/i;
  if (Object.keys(claims).some((k) => reserved.test(k)))
    throw new UserError("Set the synthetic actor with --actor and route or assignment grants with --grants.");
  if (Object.hasOwn(claims, "principalType") && !["human", "service"].includes(claims.principalType))
    throw new UserError("Use human or service for the synthetic principalType.");
  if (!spec.recordScope && !spec.contextPolicy)
    return {
      allowed: true,
      reason: "route grant",
      scope: "No record scope declared. Additional facts do not affect this check.",
    };
  const { actor, module: name, action } = options;
  const mode = spec.recordScope,
    key = spec.naming.idField;
  const scope = "Checked " + [mode && mode + " record scope",spec.contextPolicy && "context policy"].filter(Boolean).join(" and ") +
    " using synthetic facts only.";
  if (![row.createdBy?.userId, row[key]].every((s) => typeof s === "string" && /\S/.test(s)))
    return {
      allowed: false,
      reason: "missing record facts",
      scope: "Provide createdBy.userId and " + key + " with --record.",
    };
  const principal = {
    actor: { userId: actor },
    workflowPrincipal: { id: actor, type: claims.principalType, grants },
  };
  if (spec.contextPolicy) {
    const subject = { ...principal.workflowPrincipal, tenantId:claims.tenantId,
      organizationId:claims.organizationId, purpose:claims.purpose };
    const op = ["lookup", "list"].includes(action) ? "find" : action;
    const decision = require("../templates/core/db/contextPolicy").plan(spec.contextPolicy, subject, name, key, op);
    if (!decision.accepts(row)) return { allowed:false, reason:"context policy", scope };
    if (!mode) return { allowed:true, reason:"context policy", scope };
  }
  // This in-memory store has only one candidate. The generated scope
  // decides whether to forward a create or which read filter to use.
  const store = {
    create: () => true,
    findOne: (filter) => matches(filter, key, row, actor),
  };
  const schema = {
    $kimepopJournal: true,
    $kimepopWorkflow: spec.workflowPolicy,
    $kimepopRecordScope: {
      mode,
      module: name,
      authorize: () => {
        throw Error();
      },
    },
  };
  try {
    const { model } = bindScope({ schema }, store, key, { getStore: () => principal });
    const allowed = action === "create" ? model.create([row]) : model.findOne({});
    if (typeof allowed !== "boolean") throw Error();
    return { allowed, reason: mode + " record scope", scope };
  } catch (error) {
    if (error instanceof AuthorizationError) return { allowed: false, reason: mode + " record scope", scope };
    throw new UserError(
      "This generated record policy cannot be checked offline. Verify access on a test service.",
    );
  }
}

module.exports = { inspect };
