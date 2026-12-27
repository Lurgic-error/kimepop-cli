// Deterministic policy evaluation shared by the offline simulator and Node
// services. All facts, identity attributes and UTC instants are explicit.
// Never interpret a value as an expression or use the system clock here.
const numeric = new Set(["decimal", "integer", "number", "percentage"]);
const temporal = new Set(["date", "dateOnly", "timestamp"]);
const present = (v) =>
  v != null && (typeof v !== "string" || v.trim().length > 0) && (!Array.isArray(v) || v.length > 0);
const has = (record, key) => Object.hasOwn(record, key);
const fact = (record, key) => (has(record, key) ? record[key] : undefined);

// Exact decimal coefficients avoid rounding money through IEEE-754.
function decimal(value) {
  if (typeof value !== "number" && typeof value !== "string") throw Error();
  const match = /^(-?\d{1,64})(?:\.(\d{1,64}))?(?:e([+-]?\d{1,3}))?$/i.exec(String(value));
  if (!match) throw Error();
  const scale = (match[2]?.length || 0) - Number(match[3] || 0);
  if (Math.abs(scale) > 400) throw Error();
  return { units: BigInt(match[1] + (match[2] || "")), scale };
}
function arithmetic(a, b, op) {
  if (op === "multiply") return { units: a.units * b.units, scale: a.scale + b.scale };
  const scale = Math.max(a.scale, b.scale);
  const at = (v) => v.units * 10n ** BigInt(scale - v.scale);
  return { units: op === "add" ? at(a) + at(b) : at(a) - at(b), scale };
}
function instant(v) {
  const date = v instanceof Date ? v.getTime() : typeof v === "string" ? Date.parse(v) : NaN;
  if (!Number.isFinite(date)) throw Error();
  return date;
}
function compare(c, types, facts, now) {
  const value = fact(facts, c.field);
  if (c.op === "absent") return !has(facts, c.field);
  if (c.op === "null") return has(facts, c.field) && value === null;
  if (c.op === "present") return present(value);
  if (c.op === "missing") return !present(value);
  const type = types[c.field];
  if (!type || value == null) return null;
  const right = c.compareField ? fact(facts, c.compareField) : c.value;
  let order;
  if (numeric.has(type) || c.calc === "count") {
    let left;
    if (c.calc === "count" || c.calc === "sum") {
      if (!Array.isArray(value)) return null;
      left =
        c.calc === "count"
          ? decimal(value.length)
          : value.reduce((acc, item) => arithmetic(acc, decimal(item), "add"), decimal(0));
    } else {
      left = decimal(value);
      if (c.calc) left = arithmetic(left, decimal(fact(facts, c.withField)), c.calc);
    }
    order = arithmetic(left, decimal(right), "subtract").units;
  } else if (temporal.has(type)) {
    const current = type === "dateOnly" ? instant(now.slice(0, 10)) : instant(now);
    order = instant(value) - (["beforeNow", "afterNow"].includes(c.op) ? current : instant(right));
  } else {
    if (right == null) return null;
    order = String(value) === String(right) ? 0 : 1;
  }
  switch (c.op) {
    case "eq":
      return !order;
    case "ne":
      return !!order;
    case "beforeNow":
    case "lt":
      return order < 0;
    case "afterNow":
    case "gt":
      return order > 0;
    case "lte":
      return order <= 0;
    case "gte":
      return order >= 0;
    default:
      return null;
  }
}

export function evaluateRule(rule, types, facts, now) {
  // Preserve the runtime result shape. The additional reason is for synthetic
  // scenario checks only, never part of a response or stored decision.
  const { allowed, message, trace } = evaluateRulePath(rule, types, facts, now);
  return { allowed, message, trace };
}

export function evaluateRulePath(rule, types, facts, now) {
  const trace = [];
  let remaining = 500;
  function evaluate(c, depth = 0) {
    if (!c || depth > 8 || --remaining < 0) return null;
    if (c.not) {
      const result = evaluate(c.not, depth + 1);
      // Absence is unknown, including under NOT. It is never sufficient
      // evidence for an approval. Test "missing" explicitly where intended.
      return result === null ? null : !result;
    }
    if (c.all || c.any) {
      const parts = (c.all || c.any).map((child) => evaluate(child, depth + 1));
      if (!parts.length) return null;
      const decisive = !!c.any;
      return parts.includes(decisive) ? decisive : parts.includes(null) ? null : !decisive;
    }
    let result = null;
    try {
      result = compare(c, types, facts, now);
    } catch {
      /* A missing or invalid operand stays unknown. */
    }
    trace.push({ field: c.field, op: c.op, result });
    return result;
  }
  const day = now.slice(0, 10);
  if ((rule.start && day < rule.start) || (rule.end && day > rule.end))
    return { allowed: false, path: "inactive", message: "Rule " + rule.id + " is outside its effective dates.", trace };
  if (rule.match || rule.outcomes) {
    let match = -1;
    for (const [i,row] of rule.condition.any.entries()) {
      const result = evaluate(row, 1);
      if (result === null || (result && match !== -1))
        return {
          allowed: false,
          path: result === null ? "unknown" : "ambiguous",
          message: "Rule " + rule.id + " has missing or ambiguous inputs.",
          trace,
        };
      if (result) {
        match = i;
        if (rule.match === "first") break;
      }
    }
    const allowed = match >= 0 && rule.outcomes[match] === "allow";
    const source = match < 0 ? "no case matched" : "case " + (match + 1);
    const path = match < 0 ? "unmatched" : "case:" + (match + 1);
    return {allowed, path, message:"Rule " + rule.id + " · " + source + (allowed ? " · passed." : " · did not pass."), trace};
  }
  const result = evaluate(rule.condition);
  const allowed = result === true;
  const path = result === null ? "unknown" : "condition:" + result;
  return { allowed, path, message: "Rule " + rule.id + (allowed ? " passed." : " did not pass."), trace };
}

// Minutes are elapsed UTC time on selected working days. A date on the
// holiday list closes the entire UTC day. Never use the browser's timezone.
export function deadline(enteredAt, minutes, calendar) {
  let cursor = instant(enteredAt);
  let ms = minutes * 60000;
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 527040 * 60000) throw Error("Invalid interval");
  if (!calendar) return new Date(cursor + ms).toISOString();
  const days = new Set(calendar.weekdays);
  const closed = new Set(calendar.holidays);
  for (let i = 0; ms > 0 && i < 6000; i++) {
    const at = new Date(cursor);
    const midnight = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1);
    if (days.has(at.getUTCDay() || 7) && !closed.has(at.toISOString().slice(0, 10))) {
      if (midnight - cursor >= ms) return new Date(cursor + ms).toISOString();
      ms -= midnight - cursor;
    }
    cursor = midnight;
  }
  if (ms > 0) throw Error("No available working day");
  return new Date(cursor).toISOString();
}

export const supportsReviewerDelegation = true;
export const supportsWorkflowDecisions = true;
export const supportsWorkflowCompensation = true;
export const supportsWorkflowEvents = true;
export const supportsConditionalPermission = true;
export const supportsDeadlineExtension = true;

// An extension narrows existing late access. It does not move the trigger
// for notices, restart the SLA clock or lengthen a delegation.
export function extensionEnd(enteredAt, guard, calendar) {
  return deadline(enteredAt, guard.withinMinutes + guard.escalationMinutes, calendar);
}

// Display only. Use the same clock as the write boundary. Keep a partial
// minute visible until spent, even when it straddles a closed calendar day.
export function remainingMinutes(enteredAt, budget, calendar, now) {
  const start = instant(enteredAt), at = instant(now);
  if (start > at) throw Error("Invalid clock");
  if (at >= instant(deadline(enteredAt, budget, calendar))) return 0;
  if (!calendar) return budget - Math.floor((at - start) / 60000);
  let low = 0, high = budget;
  while (low + 1 < high) {
    const elapsed = Math.floor((low + high) / 2);
    if (at < instant(deadline(enteredAt, elapsed, calendar))) high = elapsed;
    else low = elapsed;
  }
  return budget - low;
}

// No delivery outcome can create this chain. Both references must come
// from completed, human-confirmed decisions on this record and policy.
function recoveryCheck(g, input, policy, deny) {
  const { actor, pending, receipt: r } = input;
  const origin = policy?.guards?.find(edge => edge.decision === "perform")?.from;
  const stale = () => deny("Review the last completed step on the current workflow.", "conflict");
  if (pending || !origin || !policy.version) return stale();
  if (g.decision === "perform") return { allowed: true };
  if (!r?.id || r.status !== g.from || !r.decidedBy || !r.reference || r.policyVersion !== policy.version)
    return stale();
  if (r.decidedBy === actor) return deny("A different reviewer must take this step.");
  if (g.decision === "reportFailure")
    return r.decision === "perform" && r.from === origin ? { allowed: true } : stale();
  const op = r.operation;
  if (r.decision !== "reportFailure" || g.to !== origin || !op?.id || op.id !== r.previousId ||
      op.from !== origin || !op.reference || !op.by || op.by === r.decidedBy) return stale();
  return op.by === actor ? deny("The person who performed this step cannot reverse it.") : { allowed: true };
}

// Called with the stored maker, editor and approval evidence. A client
// reference is a public case key, never an identity or a source of access.
export function checkDecision(g, input) {
  const { human, actor, maker, editor, receipt, pending } = input;
  const deny = (message, code = "access") => ({ allowed: false, message, code });
  if (!human || !actor || !maker || !g.permission || !input.grants?.includes(g.permission) ||
      g.role && !input.grants.includes("role:" + g.role))
    return deny("A signed-in person with decision access is required.");
  if (pending?.votes?.some(v => v.actor === actor) || pending?.claims?.coordinators?.includes(actor))
    return deny("An existing voter or coordinator cannot make this decision.");
  if (g.decision === "withdraw" || g.decision === "resubmit") {
    if (maker !== actor) return deny("Only the record creator can do this.");
  } else if (!["reject", "cancel", "reopen", "perform", "reportFailure", "compensate", "record"].includes(g.decision) ||
      !editor || maker === actor || editor === actor || pending && (!pending.editor || pending.editor === actor)) {
    return deny("An independent reviewer is required.");
  }
  if (["perform", "reportFailure", "compensate"].includes(g.decision)) return recoveryCheck(g, input, input.policy, deny);
  if (g.decision === "resubmit" || g.decision === "reopen") {
    if (!receipt?.id || receipt.status !== g.from || pending)
      return deny("Review the last completed decision before proceeding.", "conflict");
    if (g.decision === "resubmit" && (receipt.from !== g.to || !["reject", "withdraw"].includes(receipt.decision)))
      return deny("Resubmit only to the state from which this record was returned.", "conflict");
    if (g.decision === "reopen" && receipt.decidedBy === actor)
      return deny("Someone independent of the last decision must reopen this record.");
  }
  return { allowed: true };
}

// Claim only the next unfilled slot. Use the server-provided principal and
// clock. A transfer may never extend the applicant's eligibility window.
export function reviewClaim(guard, input, group, calendar) {
  const { actor, pending, now, reviewAction: action, reason, grants } = input;
  const deny = (message, code = "access") => ({ allowed: false, message, code });
  const unavailable = () => deny("The review slot changed. Reload the record.", "conflict");
  const prior = pending?.claims;
  if (guard.parallel || group < 0 || !Number.isSafeInteger(guard.claimMinutes) ||
      guard.claimMinutes < 1 || guard.claimMinutes > 1440 ||
      pending && (!pending.editor || !Array.isArray(pending.votes) || !Array.isArray(prior?.coordinators)))
    return unavailable();
  const votes = pending?.votes || [];
  let offset = 0;
  for (const [i, reviewer] of guard.reviewers.entries()) {
    for (let n = 0; n < reviewer.count && offset < votes.length; n++, offset++) {
      if (!votes[offset]?.actor || votes[offset].group !== i) return unavailable();
    }
  }
  if (offset !== votes.length) return unavailable();
  const active = slot => slot?.actor && instant(now) < instant(slot.until) ? slot : undefined;
  let request = active(prior?.request);
  let assignment = active(prior?.assignment);
  const coordinators = [...(prior?.coordinators || [])];
  const canDelegate = Number.isSafeInteger(guard.delegateMinutes) && guard.delegateMinutes >= 1 &&
    guard.delegateMinutes <= guard.claimMinutes;
  const due = canDelegate && guard.withinMinutes
    ? instant(deadline(input.enteredAt, guard.withinMinutes, calendar)) : Infinity;
  const reference = v => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_./-]{2,79}$/.test(v);
  const priorTransfer = prior?.delegation;
  if (priorTransfer && (!canDelegate || !prior.assignment || prior.request ||
      !priorTransfer.actor || priorTransfer.actor === prior.assignment.actor || coordinators.includes(priorTransfer.actor) ||
      !reference(priorTransfer.reference) || !reference(priorTransfer.offered) ||
      priorTransfer.approved !== undefined && !reference(priorTransfer.approved) ||
      instant(priorTransfer.until) > Math.min(due, instant(prior.assignment.until)))) return unavailable();
  let delegation = active(priorTransfer);
  let lastDelegation = prior?.lastDelegation;
  const withdraw = () => {
    lastDelegation = { action, at: now, reference: reason };
    delegation = undefined;
  };
  const canRoute = grants?.includes("workflow:assign");
  const routed = coordinators.includes(actor);
  const assigned = actor === assignment?.actor;
  if (action !== undefined && !reference(reason))
    return deny("Enter a case reference of 3 to 80 characters.", "rule");
  if (action === undefined || action === "request" || action === "delegate" || action === "reclaim") {
    if (canRoute || routed || !grants?.includes(guard.reviewers[group].permission))
      return deny("A qualified reviewer from the current group is required.");
    if (action === undefined) {
      if (delegation?.approved ? actor !== delegation.actor : !assigned)
        return deny("An active assignment to this reviewer is required.");
      // A vote consumes this slot and any competing request. Coordinators
      // stay disqualified even if their grant subsequently changes.
      return { allowed: true, claims: { coordinators } };
    }
    if (action === "request") {
      if (assigned || request || delegation) return unavailable();
      request = { actor, until: deadline(now, guard.claimMinutes), reference: reason };
    } else if (!assigned || !canDelegate) {
      return deny("Only the assigned reviewer can delegate or reclaim this vote.");
    } else if (action === "delegate") {
      if (!request || request.actor === actor || coordinators.includes(request.actor) || delegation) return unavailable();
      const until = Math.min(instant(deadline(now, guard.delegateMinutes)), due,
        instant(assignment.until), instant(request.until));
      if (until <= instant(now)) return unavailable();
      // The original holder's assignment is never replaced or extended.
      delegation = { ...request, offered: reason, until: new Date(until).toISOString() };
      request = lastDelegation = undefined;
    } else if (delegation) withdraw();
    else return unavailable();
  } else {
    if (!canRoute || assigned || actor === request?.actor || actor === delegation?.actor)
      return deny("An independent review coordinator is required.");
    if (!routed) {
      if (coordinators.length >= 128) return unavailable();
      coordinators.push(actor);
    }
    if (delegation) {
      if (action === "approveDelegation" && !delegation.approved)
        delegation = { ...delegation, approved: reason };
      else if (action === "revokeDelegation") withdraw();
      else return unavailable();
    } else if (action === "assign" || action === "reassign") {
      if (!request || (action === "assign") === !!assignment) return unavailable();
      assignment = request;
      request = undefined;
    } else if (action === "decline" && request) request = undefined;
    else if (action === "release" && assignment) assignment = undefined;
    else return unavailable();
  }
  return {
    allowed: true,
    message: "Review routing confirmed. No vote recorded.",
    pending: {
      to: guard.to, editor: pending?.editor || input.editor, votes: [...votes],
      claims: { coordinators, ...(assignment && { assignment }), ...(request && { request }),
        ...(delegation && { delegation }), ...(lastDelegation && { lastDelegation }) },
    },
  };
}

// The caller validates the status graph and base route grant independently.
// These checks only narrow that authority. No runtime state changes here.
export function evaluateTransition(policy, types, input) {
  const { from, to, record, actor, maker, editor, reason, human, now, enteredAt, pending } = input;
  const grants = new Set(input.grants || []);
  const trace = [];
  const fail = (message, code = "rule") => ({ allowed: false, message, trace, code });
  const permit = (grant) => grants.has(grant);
  const check = (name, result) => {
    trace.push({ field: name, result });
    return result;
  };
  if (!actor) return fail("Sign in to change this record.", "access");
  for (const rule of policy.rules || []) {
    if (!rule.onWrite) continue;
    const answer = evaluateRule(rule, types, record, now);
    trace.push(...answer.trace);
    if (!answer.allowed) return fail(answer.message);
  }
  const g = policy.guards?.find((guard) => guard.from === from && guard.to === to);
  if (input.reviewAction !== undefined && (!g?.claimMinutes || !g.reviewers?.length))
    return fail("Choose a transition that accepts review requests.");
  if (g) {
    if (g.permission && !check("Permission", permit(g.permission)))
      return fail("Permission required.", "access");
    if (g.role && !check("Role", permit("role:" + g.role))) return fail("Role required.", "access");
    if (g.independent || g.reviewers) {
      const independent = !!(
        human &&
        maker &&
        editor &&
        actor !== maker &&
        actor !== editor &&
        (!pending || pending.editor !== actor)
      );
      if (!check("Independent human reviewer", independent))
        return fail("An independent human reviewer is required.", "access");
    }
    if (g.reason && !check("Reason", present(reason))) return fail("Enter a reason for the decision.");
    if (g.decision) {
      const verdict = checkDecision(g, { ...input, policy });
      if (!check("Decision " + g.decision, verdict.allowed)) return fail(verdict.message, verdict.code);
      if (typeof reason !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_./-]{2,79}$/.test(reason.trim()))
        return fail("Enter a case reference of 3 to 80 characters.");
    }
    for (const field of [...(g.required || []), g.evidence, g.signature].filter(Boolean))
      if (!check(field, present(fact(record, field))))
        return fail("Complete " + field + " before this transition.");
    if (g.rule) {
      const rule = policy.rules?.find((r) => r.id === g.rule);
      if (!rule) return fail("The selected rule is unavailable.");
      const answer = evaluateRule(rule, types, record, now);
      trace.push(...answer.trace);
      if (!answer.allowed) return fail(answer.message);
    }
    if (g.unlessRule || g.extraPermission) {
      const standard = policy.rules?.find(r => r.id === g.unlessRule);
      if (!standard || !g.extraPermission) return fail("The conditional permission is incomplete.", "access");
      const answer = evaluateRule(standard, types, record, now);
      trace.push(...answer.trace);
      if (!answer.allowed && !check("Additional permission", permit(g.extraPermission)))
        return fail("Additional permission required.", "access");
    }
    if (g.afterMinutes || g.withinMinutes) {
      const due = (n) => instant(deadline(enteredAt, n, policy.calendar));
      if (g.afterMinutes && !check("Minimum wait", instant(now) >= due(g.afterMinutes)))
        return fail("The waiting period has not ended.");
      if (g.withinMinutes && !check("Deadline", instant(now) <= due(g.withinMinutes))) {
        if (!g.escalation) return fail("The deadline has passed.");
        if (!check("Escalation permission", permit(g.escalation)))
          return fail("An escalation permission is required.", "access");
        if (g.escalationMinutes !== undefined &&
            !check("Extension limit", instant(now) <= instant(extensionEnd(enteredAt, g, policy.calendar))))
          return fail("The late review extension has ended.");
      }
    }
    if (g.reviewers) {
      if (pending && pending.to !== to) return fail("Finish the active review first.", "conflict");
      const votes = pending?.votes || [];
      if (votes.some((v) => v.actor === actor)) return fail("Already reviewed by this person.", "access");
      const group = g.reviewers.findIndex(
        (reviewer, i) =>
          votes.filter((v) => v.group === i).length < reviewer.count &&
          (!g.parallel || permit(reviewer.permission)),
      );
      let claims;
      if (g.claimMinutes) {
        const result = reviewClaim(g, input, group, policy.calendar);
        check("Review assignment", result.allowed);
        if (!result.allowed || result.pending) return { ...result, trace };
        claims = result.claims;
      }
      if (group < 0 || !check("Reviewer group", permit(g.reviewers[group].permission)))
        return fail("A reviewer from the required group must act.", "access");
      const next = [...votes, { actor, group }];
      const needed = g.reviewers.reduce((n, r) => n + r.count, 0);
      if (next.length < needed)
        return {
          allowed: true,
          trace,
          pending: { to, votes: next, editor: pending?.editor || editor, ...(claims && { claims }) },
          message: "Vote recorded. " + (needed - next.length) + " more required.",
        };
    }
  }
  return { allowed: true, trace, ...(g?.decision && { decision: g.decision }),
    ...(g?.auditEvent && { auditEvent: g.auditEvent }), message: "All configured checks passed." };
}
