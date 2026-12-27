// Keep the real write and the simulator on the same pure rule interpreter.
// Do not accept actor attributes, historical votes or clocks from the body.
const { createHash } = require("node:crypto");
// Use Node's loader for the shared ESM interpreter even when these routes
// are loaded by Jest 29, whose CommonJS transformer cannot parse .mjs.
const nativeRequire = process.getBuiltinModule("module").createRequire(__filename);
const { evaluateTransition, reviewClaim, supportsReviewerDelegation, supportsWorkflowDecisions,
  supportsWorkflowCompensation, supportsWorkflowEvents, supportsConditionalPermission, supportsDeadlineExtension } = nativeRequire("./workflow-policy.mjs");
const { reasonFor } = require("./numbering");
const { AuthorizationError, BusinessRuleError, ConflictError, ValidationError } = require("../builders/errors/types");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, canonical(value[k])]),
        )
      : value;

const policyFingerprint = policy => digest(JSON.stringify(canonical(policy)));

// Read each active dependency once in the current write transaction. The
// generated lookup is the only source of related facts. A missing link and
// an unreadable target must never be treated as the same condition.
function bindRelatedStatus(policy, types, apply, lookup) {
  const dependencies = new Map();
  function collect(c, fields) {
    if (c.not) return collect(c.not, fields);
    if (c.all || c.any) return (c.all || c.any).forEach(child => collect(child, fields));
    for (const key of [c.field, c.compareField, c.withField]) {
      if (!key?.startsWith("@related.")) continue;
      const field = /^@related\.([a-zA-Z][a-zA-Z0-9_]*)\.status$/.exec(key)?.[1];
      if (!field || types[field] !== "ref" || typeof lookup !== "function")
        throw Error("Upgrade the runtime and regenerate the module before using related statuses.");
      fields.add(field);
      types[key] = "string";
    }
  }
  for (const rule of policy.rules || []) {
    const fields = new Set();
    collect(rule.condition, fields);
    if (fields.size) dependencies.set(rule.id, fields);
  }
  if (!dependencies.size) return apply;
  async function checked(input) {
    const { previous, set, session, principal } = input;
    if (!principal?.id || !session) throw new AuthorizationError();
    const row = { ...previous, ...set };
    const active = policy.guards?.find(g => g.from === previous?.status && g.to === row.status);
    const related = Object.create(null);
    for (const rule of policy.rules) {
      // A permission waiver is another active rule. Resolve its dependencies
      // before evaluation so an unread parent cannot look like an absent one.
      if (!rule.onWrite && rule.id !== active?.rule && rule.id !== active?.unlessRule) continue;
      for (const field of dependencies.get(rule.id) || []) {
        const key = "@related." + field + ".status";
        const id = row[field];
        if (Object.hasOwn(related, key) || id == null) continue;
        if (typeof id !== "string" || !id) throw new AuthorizationError();
        const status = await lookup(field, id, session);
        if (typeof status !== "string" || !status) throw new AuthorizationError();
        related[key] = status;
      }
    }
    return apply(input, related);
  }
  return Object.assign(checked, apply);
}

function bindWorkflow(policy, types, access) {
  const fingerprint = policyFingerprint(policy);
  const ruleTypes = { ...types };
  for (const [key, type] of Object.entries(types)) {
    ruleTypes["@previous." + key] = type;
    ruleTypes["@input." + key] = type;
  }
  for (const field of ["@actor.userId", "@actor.organizationId", "@actor.principalType", "@command.action", "@previous.status"])
    ruleTypes[field] = "string";
  const claims = policy.guards?.filter(g => g.claimMinutes || g.decision) || [];
  const decisions = claims.some(g => g.decision);
  if (policy.guards?.some(g => g.extraPermission || g.unlessRule) && !supportsConditionalPermission)
    throw Error("Upgrade the runtime before enforcing conditional permissions.");
  if (policy.guards?.some(g => g.escalationMinutes !== undefined) && !supportsDeadlineExtension)
    throw Error("Upgrade the runtime and regenerate the module before enforcing deadline extensions.");
  if (claims.some(g => g.auditEvent) && !supportsWorkflowEvents)
    throw Error("Upgrade the runtime and regenerate the module before using workflow events.");
  const recovery = claims.some(g => ["perform", "reportFailure", "compensate"].includes(g.decision));
  if (recovery && !supportsWorkflowCompensation)
    throw Error("Upgrade the runtime and regenerate the module before using workflow compensation.");
  if (decisions && (!supportsWorkflowDecisions || !Array.isArray(access?.statuses)))
    throw Error("Upgrade the runtime and regenerate the module before using workflow decisions.");
  if (claims.length && (!access?.read || !access.change || typeof access.authorize !== "function" ||
      typeof reviewClaim !== "function"))
    throw Error("Upgrade the runtime and regenerate the module before using reviewer claims.");
  function applyWorkflow({ key, previous, changes, set, principal, statusCommand, reviewTask, claimVersion, qualified }, related) {
    if (!principal?.id) throw new AuthorizationError();
    const grants = principal.grants;
    // A named role and a human assertion are exact signed capabilities.
    // A wildcard grant or a known service actor cannot stand in for a person.
    const human = principal.type === "human" || (!principal.type && grants.includes("workflow:human"));
    const previousState = previous?.metadata?.workflow;
    const actorKey = (id) => (typeof id === "string" && id.trim() ? digest(JSON.stringify([key, id])) : "");
    const actor = actorKey(principal.id);
    if (!actor) throw new AuthorizationError();
    const maker = actorKey(previous?.createdBy?.userId);
    const editor = actorKey(previous?.lastModifiedBy?.userId);
    const now = new Date().toISOString();
    const record = { ...previous, ...set };
    const from = previous?.status,
      to = record.status;
    const reason = reasonFor(changes.metadata);
    const archive = decisions && previous && !previous.isArchived && record.isArchived;
    const restore = decisions && previous?.isArchived && record.isArchived === false;
    const moved = previous && from !== to && !archive && !restore;
    if (reviewTask !== undefined &&
        (!applyWorkflow.requiresClaim(from, to) || reviewTask?.to !== to || typeof reviewTask.action !== "string"))
      throw new ValidationError("Choose a valid review task.", ["reviewTask"]);
    if (applyWorkflow.requiresClaim(from, to)) {
      if (!statusCommand || !qualified || !principal.liveSession) throw new AuthorizationError();
      if (claimVersion !== previous.version)
        throw new ConflictError("Review the current record before acting.");
    }
    const adopting =
      previous && (previousState?.version !== policy.version || previousState?.fingerprint !== fingerprint);
    if (adopting) {
      if (
        policy.migrateFrom !== (previousState?.version ?? 0) ||
        previousState?.receipt?.decision === "reportFailure" ||
        previousState?.pending ||
        moved ||
        !statusCommand ||
        !reason
      )
        throw new ConflictError(
          "This record belongs to a different workflow version. Review migration before editing.",
        );
      if (
        !human ||
        !maker ||
        !editor ||
        actor === maker ||
        actor === editor ||
        !grants.includes("workflow:migrate") ||
        (claims.length && !principal.liveSession)
      )
        throw new AuthorizationError();
    } else if (previous && !moved && statusCommand) {
      throw new BusinessRuleError("The record is already in this status.");
    }
    // Archiving can implicitly set status to "archived". Only an actual
    // decision (including an allowed return) can end an active review.
    if (previousState?.pending && (!moved || record.isArchived !== previous.isArchived))
      throw new ConflictError("Complete or return the active review before editing the record.");
    const enteredAt = previousState?.enteredAt ?? previous?.lastModifiedAt ?? now;
    // Bind facts to a disposable view, never to the mutation or its audit.
    const facts = Object.fromEntries(Object.entries(record).filter(([key]) => !key.startsWith("@")));
    if (related) Object.assign(facts, related);
    facts["@command.action"] = !previous ? "create" : statusCommand ? "changeStatus"
      : set.isArchived === true ? "archive" : previous.isArchived && set.isArchived === false ? "restore" : "update";
    for (const [field, value] of [["userId", principal.id], ["organizationId", principal.organizationId], ["principalType", principal.type]]) {
      if (typeof value === "string" && value) facts["@actor." + field] = value;
    }
    for (const key of Object.keys(types)) {
      if (previous && Object.hasOwn(previous, key)) facts["@previous." + key] = previous[key];
      if (changes && Object.hasOwn(changes, key)) facts["@input." + key] = changes[key];
    }
    if (previous && Object.hasOwn(previous, "status")) facts["@previous.status"] = previous.status;
    const result = evaluateTransition(policy, ruleTypes, {
      from,
      to,
      record: facts,
      actor,
      maker,
      editor,
      reason,
      grants,
      human,
      now,
      enteredAt,
      pending: previousState?.pending,
      receipt: previousState?.receipt,
      reviewAction: reviewTask?.action,
    });
    if (!result.allowed) {
      if (result.code === "access") throw new AuthorizationError();
      if (result.code === "conflict") throw new ConflictError(result.message);
      throw new BusinessRuleError(result.message);
    }
    if (result.pending) {
      if (!statusCommand) throw new BusinessRuleError("Use the status endpoint for reviews.");
      set.status = from;
    }
    if (reviewTask !== undefined) {
      if (!result.pending) throw new ConflictError("A review task cannot complete a decision.");
      // Effective grants and all business checks were evaluated on the same
      // version. A routing write changes only the decision and its revision.
      for (const name of Object.keys(set)) if (name !== "version") delete set[name];
    }
    // A partial vote keeps the prior receipt. The final transition issues
    // one reference for the new revision, including on resubmission.
    const receipt = moved && !result.pending ? {
      id: digest(JSON.stringify([key, previous.version + 1, from, to, policy.version])),
      status: to, revision: previous.version + 1, at: now,
      ...(result.decision && {
        decision: result.decision, from, reference: reason.trim(), decidedBy: actor,
        ...(result.auditEvent && { auditEvent: result.auditEvent }),
        ...(previousState?.receipt?.id && { previousId: previousState.receipt.id }),
      }),
    } : previousState?.receipt;
    if (moved && !result.pending && ["perform", "reportFailure", "compensate"].includes(result.decision)) {
      receipt.policyVersion = policy.version;
      const prior = previousState?.receipt;
      if (result.decision === "reportFailure") {
        receipt.operation = { id: prior.id, from: prior.from, by: prior.decidedBy, reference: prior.reference };
      } else if (result.decision === "compensate") {
        receipt.operation = prior.operation;
        receipt.failureReference = prior.reference;
      }
    }
    set.metadata = {
      ...previous?.metadata,
      ...set.metadata,
      workflow: {
        version: policy.version,
        fingerprint,
        enteredAt: moved && !result.pending ? now : enteredAt,
        ...(archive && { archiveStatus: from }),
        ...(receipt ? { receipt } : {}),
        ...(result.pending ? { pending: result.pending } : {}),
        ...(adopting ? { migratedFrom: policy.migrateFrom } : {}),
      },
    };
  }
  if (decisions) applyWorkflow.restoreStatus = prior => {
    const { archiveStatus, receipt } = prior.metadata?.workflow || {};
    if (!archiveStatus || archiveStatus === "archived" || !access.statuses.includes(archiveStatus) ||
        receipt && receipt.status !== archiveStatus)
      throw new ConflictError("Check the workflow history before restoring this record.");
    return archiveStatus;
  };
  applyWorkflow.requiresClaim = (from, to) => claims.some(g => g.from === from && g.to === to);
  applyWorkflow.eventLabel = (from, to) => claims.find(g => g.from === from && g.to === to)?.auditEvent;
  applyWorkflow.authorizeClaim = async (context, previous) => {
    const { hasPermission } = require("./authorize");
    const principal = context?.workflowPrincipal;
    if (!access || !principal?.liveSession || !principal.id || principal.id !== context.actor?.userId ||
        !hasPermission(principal.grants, access.read) || !hasPermission(principal.grants, access.change))
      throw new AuthorizationError();
    try {
      if ((await access.authorize(context.actor, previous)) === true) return true;
    } catch {
      // An authored policy error can include private facts.
    }
    throw new AuthorizationError();
  };
  return bindRelatedStatus(policy, ruleTypes, applyWorkflow, access?.relatedStatus);
}
module.exports = { bindWorkflow, policyFingerprint, supportsRelatedStatus: true, supportsReviewerClaims: true, supportsReviewerDelegation,
  supportsWorkflowDecisions, supportsWorkflowCompensation, supportsWorkflowEvents, supportsConditionalPermission,
  supportsConditionalRelated: true, supportsDeadlineExtension };
