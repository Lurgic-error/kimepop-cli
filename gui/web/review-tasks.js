// Read-only guidance from the saved project and this caller's record. Only
// the authenticated status endpoint decides eligibility and records a vote.
import { responsiveChoices, button, el, label, picker } from "./ui.js";
import { reviewerGrants, decisionLabels, creatorDecision, recoveryKinds } from "./domain.mjs";
import { deadline, checkDecision, extensionEnd, remainingMinutes } from "../../templates/core/utils/workflow-policy.mjs";

const note = (text) => el("p", { class: "adm-note" }, text);
const human = (guard) => !!(guard?.independent || guard?.reviewers?.length);
const detail = (name, value) => el("div", {}, el("dt", {}, name), el("dd", {}, value));
const effect = {
  perform: "Confirm this step on one record. If the work later fails, a different reviewer can report the failure.",
  reportFailure: "Report only a confirmed failure. Check an uncertain outcome first. The status will change to await independent review.",
  compensate: "Restore only the local status on this record. Configured status events still run. Check external transactions separately.",
};
function receiptFacts(receipt, item) {
  if (!recoveryKinds.includes(receipt?.decision)) return [];
  const done = receipt.decision === "compensate";
  const operation = receipt.decision === "perform" ? receipt : receipt.operation;
  const facts = [item("Step reference", operation?.reference || "—"), item("Step receipt", operation?.id || "—")];
  if (receipt.decision !== "perform") facts.push(
    item("Failure reference", (done ? receipt.failureReference : receipt.reference) || "—"),
    item("Failure receipt", (done ? receipt.previousId : receipt.id) || "—"));
  if (done) facts.push(item("Compensation reference", receipt.reference), item("Compensation receipt", receipt.id));
  return facts;
}
const votesFor = (row, guard) => {
  const pending = row.metadata?.workflow?.pending;
  const votes = pending?.to === guard.to && Array.isArray(pending.votes) ? pending.votes : [];
  return (guard.reviewers || []).map(({ permission, count }, i) => ({
    permission, count, done: votes.filter((vote) => vote?.group === i).length,
  }));
};
function progress(row, guard) {
  if (guard.reviewers && !row.metadata?.workflow) return "Open to check progress";
  const groups = votesFor(row, guard);
  const done = groups.reduce((sum, group) => sum + group.done, 0);
  const needed = groups.reduce((sum, group) => sum + group.count, 0);
  return needed ? done + " of " + needed + " votes" : "Independent review";
}

const actions = {
  request: "Request assignment", assign: "Assign reviewer", reassign: "Reassign reviewer",
  delegate: "Delegate vote", approveDelegation: "Approve delegation",
  reclaim: "Reclaim vote", revokeDelegation: "Revoke delegation",
  decline: "Decline request", release: "Release assignment", vote: "Record vote",
};
const routingText = {
  request: "Ask a coordinator to assign this vote to you.",
  assign: "Assign the next vote to the person who requested it.",
  reassign: "Transfer the vote to the new applicant. The previous reviewer loses this assignment.",
  delegate: "Offer this vote to the pending applicant. You keep the vote until an independent coordinator approves the offer.",
  approveDelegation: "Allow the applicant to vote until the earliest expiry. They must still qualify. The original reviewer can reclaim this vote.",
  reclaim: "End this offer or delegation. Your original assignment keeps its expiry.",
  revokeDelegation: "End this offer or delegation. The original reviewer keeps the assignment until its original expiry.",
  decline: "Clear the pending request. Any current assignment stays in place.",
  release: "End the current assignment. A new reviewer must be assigned before voting.",
  vote: "Only the person with the current assignment can vote.",
};

// Limit the drawer to public audit metadata returned for this one record.
// Some services omit revisions. Never infer them from the number of events.
const reviewEvents = {
  REVIEW_REQUESTED: "Assignment requested", REVIEW_ASSIGNED: "Reviewer assigned",
  REVIEW_REASSIGNED: "Reviewer reassigned", REVIEW_DECLINED: "Request declined",
  REVIEW_RELEASED: "Assignment released", REVIEW_DELEGATION_REQUESTED: "Delegation requested",
  REVIEW_DELEGATED: "Delegation approved", REVIEW_RECLAIMED: "Vote reclaimed",
  REVIEW_DELEGATION_REVOKED: "Delegation revoked", WORKFLOW_REVIEWED: "Vote recorded",
  WORKFLOW_MIGRATED: "Policy adopted", STATUS_CHANGED: "Status changed",
};
export function reviewTimeline(events) {
  return events.flatMap(row => {
    const action = row?.action || row?.event || row?.eventName;
    if (typeof action !== "string") return [];
    const key = Object.keys(reviewEvents).find(k => action === k || action.endsWith("_" + k));
    if (!key) return [];
    return [{ step: reviewEvents[key], at: row.occurredAt || row.time || row.at, version: row.version }];
  });
}

// This is an estimate for navigation. The server checks the current actor,
// deadline and reviewed revision together when the user confirms.
function reviewSlot(row, guard) {
  const state = row.metadata?.workflow;
  const claims = state?.pending?.claims;
  if (!state || state.pending && (!claims || !Array.isArray(state.pending.votes)))
    return { unavailable: true, label: "Review unavailable" };
  const active = slot => slot?.reference && Date.parse(slot.until) > Date.now() ? slot : null;
  const request = active(claims?.request);
  const assignment = active(claims?.assignment);
  const delegation = assignment && active(claims?.delegation);
  return {
    request, assignment, delegation,
    group: votesFor(row, guard).find(g => g.done < g.count)?.permission,
    label: delegation ? (delegation.approved ? "Delegated" : "Delegation awaiting approval") :
      request ? (assignment ? "Transfer requested" : "Assignment requested") :
      assignment ? "Assigned" : (claims?.assignment || claims?.request ? "Expired" : "Awaiting request"),
  };
}

function availableActions(slot, guard, grants, personal) {
  if (slot.unavailable || !slot.group) return [];
  const { request, assignment, group } = slot;
  const known = Array.isArray(grants);
  if (known && ((guard.permission && !grants.includes(guard.permission)) ||
      (guard.role && !grants.includes("role:" + guard.role)))) return [];
  const coordinator = grants?.includes("workflow:assign");
  const choices = [];
  if (personal || guard.delegateMinutes) {
    if (!known || !personal?.actor || personal.excluded) return [];
    const { delegation } = slot;
    const actor = personal.actor;
    const holder = assignment?.actor === actor;
    const candidate = request?.actor === actor || delegation?.actor === actor;
    if (coordinator) {
      if (holder || candidate) return [];
      if (delegation) return delegation.approved ? ["revokeDelegation"] : ["approveDelegation", "revokeDelegation"];
      if (request) choices.push(assignment ? "reassign" : "assign", "decline");
      if (assignment) choices.push("release");
    } else if (!personal.routed && grants.includes(group)) {
      if (holder) {
        if (delegation) choices.push("reclaim");
        else if (request && guard.delegateMinutes && !personal.late) choices.push("delegate");
        if (!delegation?.approved) choices.push("vote");
      } else if (candidate && delegation?.approved) choices.push("vote");
      else if (!request && !delegation) choices.push("request");
    }
    return choices;
  }
  if (!known || (!coordinator && grants.includes(group))) {
    if (assignment) choices.push("vote");
    if (!request) choices.push("request");
  }
  if (!known || coordinator) {
    if (request) choices.push(assignment ? "reassign" : "assign", "decline");
    if (assignment) choices.push("release");
  }
  return choices;
}

// Read a bounded window through the same scoped list endpoint as Records.
// Surface a changed page boundary instead of silently dropping duplicates.
export async function taskWindow(fetchPage, batch, id, signal) {
  const perWindow = 4;
  const start = (batch - 1) * perWindow + 1;
  const items = [];
  const seen = new Set();
  let more, pages;
  for (let page = start; page < start + perWindow; page++) {
    signal.throwIfAborted();
    const result = await fetchPage(page);
    signal.throwIfAborted();
    if (!Array.isArray(result.data) || result.data.length > 50)
      throw Error("The service did not return a supported task page. Check the module’s list route.");
    for (const row of result.data) {
      if (typeof row?.[id] !== "string" || !row[id] || seen.has(row[id]))
        throw Error("The record list changed. Refresh the inbox before reviewing a task.");
      seen.add(row[id]);
      items.push(row);
    }
    more = result.meta?.hasNext === true;
    pages = result.meta?.pages;
    if (!more) break;
  }
  return { items, meta: { hasNext: more, pages: pages && Math.ceil(pages / perWindow) } };
}

export function recordWorkflow(module, source, setup) {
  const behavior = source?.behavior || {};
  const policy = behavior.workflowPolicy;
  const owners = Object.values(behavior.customActions || {}).flatMap((action) => action.to || []);
  const guards = policy?.guards || [];
  const expiry = behavior.schedule?.expireFrom
    ? guards.find(g => g.from === behavior.schedule.expireFrom && g.to === "expired")
    : undefined;
  const hasDecisions = guards.some(g => g.decision);
  const hasClaims = hasDecisions || guards.some(g => g.claimMinutes);
  const hasDelegation = guards.some(g => g.delegateMinutes);
  const hasDeadlines = guards.some(g => g.withinMinutes);
  const names = new Set(reviewerGrants(policy));
  function passed(row, guard) {
    const current = row.metadata?.workflow;
    if (row.isArchived || !guard?.withinMinutes || guard.from !== row.status ||
        !current?.enteredAt || current.version !== policy.version) return;
    try {
      const at = deadline(current.enteredAt, guard.withinMinutes, policy.calendar);
      if (Date.now() > Date.parse(at)) return at;
    } catch { /* Do not infer a deadline from missing or malformed metadata. */ }
  }
  function overdue(row) {
    if (!hasDeadlines) return "";
    const targets = guards.filter(g => passed(row, g)).map(g => g.to);
    return targets.length ? "Overdue · To " + targets.join(", ") : "";
  }
  function timing(row, guard, grants) {
    const at = passed(row, guard);
    if (!at) return;
    const required = guard.escalation;
    const end = guard.escalationMinutes && extensionEnd(row.metadata.workflow.enteredAt, guard, policy.calendar);
    if (end && Date.now() > Date.parse(end))
      return { at, end, blocked: true, message: "The late review extension ended at " + end + ". Check for another allowed status." };
    const blocked = !required || names.has(required) && Array.isArray(grants) && !grants.includes(required);
    return { at, end, blocked, message: !required
      ? "The deadline passed. This transition has no escalation permission. Check for another allowed status."
      : blocked ? "This overdue step requires " + required + ". Ask an authorized reviewer to act."
      : "This overdue step requires " + required + ". The service checks current access and timing before it accepts the decision." };
  }
  const setupIssue = !hasClaims ? "" : setup?.stale?.includes(module.name)
    ? "Upgrade required" : setup?.needsSession ? "Live IAM required" : "";
  function inboxHelp(subject, grants) {
    if (setupIssue === "Upgrade required")
      return "Review the framework upgrade and regenerate this service before opening its tasks.";
    if (setupIssue || !Array.isArray(grants))
      return "Enable account policy on the IAM service, restart it and sign in with a live session to see your tasks.";
    if (!subject)
      return "Ask the service administrator for record and status access, a human account and an explicit reviewer or coordinator permission.";
    return "";
  }
  // Resolve the caller against the same record-scoped digest stored by the
  // service. This is only a display hint. Never persist a subject in history.
  const personal = new WeakMap();
  async function identify(row, subject, go) {
    if (!hasClaims || !subject || row.isArchived || !row[module.idField]) return;
    const pending = row.metadata?.workflow?.pending;
    const key = async id => {
      if (!id) return "";
      let pair = JSON.stringify([row[module.idField], id]);
      if (go) pair = pair.replace(/[<>&\u2028\u2029]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pair));
      return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
    };
    const [actor, maker, editor] = await Promise.all([key(subject),
      hasDecisions && key(row.createdBy?.userId), hasDecisions && key(row.lastModifiedBy?.userId)]);
    personal.set(row, {
      actor, maker, editor,
      excluded: row.createdBy?.userId === subject || row.lastModifiedBy?.userId === subject ||
        pending?.editor === actor || pending?.votes?.some(vote => vote.actor === actor),
      routed: pending?.claims?.coordinators?.includes(actor),
    });
  }
  function adoption(row) {
    if (!hasClaims || row.isArchived) return;
    const current = row.metadata?.workflow;
    if (current?.version === policy.version) return;
    const prior = current === undefined ? 0 : current?.version;
    if (!Number.isSafeInteger(prior) || prior < 0 || (current && prior === 0))
      return { label: "Policy unavailable", message: "Check the workflow marker on the service before continuing." };
    const before = prior ? "Policy v" + prior : "No policy marker";
    if (current?.receipt?.decision === "reportFailure")
      return { label: before + " · Open recovery", message: "Complete the reported failure under the previous workflow before adopting a newer version." };
    if (current?.pending)
      return { label: before + " · Open review", message: "Resolve this decision under the earlier policy before upgrading the record." };
    const eligible = policy.migrateFrom === prior && prior < policy.version && !owners.includes(row.status);
    if (!eligible)
      return { label: before + " · Review required", message: "This policy cannot adopt the saved record. Check its prior version and the allowed migration in Workflow." };
    return { label: before + " → v" + policy.version, prior, eligible,
      message: "An independent person with workflow:migrate can adopt this policy. This leaves the current status unchanged." };
  }
  function setupNotice(row) {
    const earlier = adoption(row);
    if (earlier && !earlier.eligible) return note(earlier.message);
    if (setupIssue) return note(setupIssue === "Upgrade required"
      ? "Review the framework upgrade and regenerate this service before routing a review."
      : "Enable account policy on the IAM service, restart it and sign in with a live session before routing or voting.");
    return earlier ? note(earlier.message) : null;
  }
  const transitions = (row) => {
    const next = behavior.transitions ? behavior.transitions[row.status] || [] : module.statuses || [];
    const target = row.metadata?.workflow?.pending?.to;
    return next.filter((to) =>
      to !== row.status && to !== "archived" && !owners.includes(to) &&
      (!target || target === to || !guardFor(row, to)?.reviewers));
  };
  const guardFor = (row, to) => guards.find((guard) => guard.from === row.status && guard.to === to);
  function canDecide(row, guard, grants) {
    const caller = personal.get(row);
    const current = row.metadata?.workflow;
    if (!caller || !current || adoption(row) || setupIssue) return false;
    return checkDecision(guard, { ...caller, human: true, grants,
      receipt: current.receipt, pending: current.pending, policy }).allowed;
  }
  const states = (row, grants) => setupIssue === "Upgrade required" ? [] :
    transitions(row).filter(to => {
      const g = guardFor(row, to);
      if (expiry && g === expiry) return false;
      return g?.decision ? canDecide(row, g, grants) : !setupIssue || !g?.claimMinutes;
    });
  const routed = (row, grants) => states(row, grants).some(to => {
    const guard = guardFor(row, to);
    return guard?.claimMinutes || guard?.decision;
  });
  const choicesFor = (row, guard, grants, inbox) => {
    if (!inbox && !guard.delegateMinutes) return availableActions(reviewSlot(row, guard), guard, grants);
    const caller = personal.get(row);
    if (!caller || timing(row, guard, grants)?.blocked) return [];
    const entered = row.metadata?.workflow?.enteredAt;
    if (guard.afterMinutes && (!entered ||
        Date.now() < Date.parse(deadline(entered, guard.afterMinutes, policy.calendar)))) return [];
    return availableActions(reviewSlot(row, guard), guard, grants, { ...caller, late: !!passed(row, guard) });
  };
  function inboxTasks(row, grants) {
    const caller = personal.get(row);
    const tasks = [];
    if (!caller || row.isArchived || adoption(row) || setupIssue) return tasks;
    for (const to of states(row, grants)) {
      const guard = guardFor(row, to);
      if (guard?.decision) {
        const state = row.metadata.workflow;
        if (timing(row, guard, grants)?.blocked || guard.afterMinutes &&
            (!state.enteredAt || Date.now() < Date.parse(deadline(state.enteredAt, guard.afterMinutes, policy.calendar))))
          continue;
        tasks.push({ to, next: decisionLabels[guard.decision], reference: state.receipt?.reference,
          expires: guard.withinMinutes && state.enteredAt
            ? deadline(state.enteredAt, guard.withinMinutes + (guard.escalationMinutes || 0), policy.calendar) : undefined });
        continue;
      }
      if (!guard?.claimMinutes || caller.excluded) continue;
      const slot = reviewSlot(row, guard);
      const options = choicesFor(row, guard, grants, true);
      const { request, assignment, delegation } = slot;
      const waiting = !options.length && !caller.routed && !grants.includes("workflow:assign") &&
        grants.includes(slot.group) && (!guard.permission || grants.includes(guard.permission)) &&
        (!guard.role || grants.includes("role:" + guard.role)) && !timing(row, guard, grants)?.blocked &&
        (request?.actor === caller.actor || delegation?.actor === caller.actor && !delegation.approved);
      if (!options.length && !waiting) continue;
      const active = delegation || request || assignment;
      tasks.push({
        to, next: waiting ? "Waiting for approval" : actions[options[0]],
        reference: active?.reference, expires: active?.until,
      });
    }
    return tasks;
  }
  function inboxItem(row, grants) {
    const tasks = inboxTasks(row, grants);
    if (tasks.length < 2) return tasks[0];
    return { next: tasks.map(t => t.next).join(" or "), to: tasks.map(t => t.to).join(" or ") };
  }
  function feedback(row) {
    const state = row.metadata?.workflow, last = state?.receipt;
    if (!row.isArchived && expiry && row.status === expiry.from) {
      if (state?.version === policy.version && state.enteredAt) {
        try {
          const when = minutes => deadline(state.enteredAt, minutes, policy.calendar);
          const until = when(expiry.withinMinutes);
          return el("div", { class: "adm-guidance" },
            el("dl", { class: "adm-review-facts" },
              detail("Eligible from (UTC)", when(expiry.afterMinutes)), detail("Deadline (UTC)", until)),
            note(Date.now() > Date.parse(until)
              ? "The expiry window closed. Check the run history in Jobs before reviewing the workflow."
              : "Only the scheduled worker can change this status. Check activation and the next run in Jobs."));
        } catch { /* A missing or invalid clock never authorizes a manual change. */ }
      }
      return note("Expiry window unavailable. Check the workflow version and the schedule in Jobs.");
    }
    if (!last?.decision || last.status !== row.status || state.version !== policy?.version) return;
    const g = guards.find(g => g.from === last.from && g.to === last.status && g.decision === last.decision);
    if (!g || !Object.hasOwn(decisionLabels, g.decision)) return;
    const recovery = receiptFacts(last, detail);
    return el("div", { class: "adm-guidance" },
      el("dl", { class: "adm-review-facts" },
        detail("Last decision", decisionLabels[g.decision] + " · " + g.from + " → " + g.to),
        last.auditEvent ? detail("Audit event", last.auditEvent) : null,
        ...(recovery.length ? recovery : [detail("Case reference", last.reference || "—")]),
        detail("Decision version", last.revision)),
      last.decision === "reportFailure" ? note("Awaiting independent compensation. The service checks the same failure receipt when you confirm.") :
        last.decision === "compensate" ? note("Local status restored. This receipt covers only this record.") : null,
      g.guidance ? note(g.guidance) : null);
  }
  function command(row, grants) {
    const earlier = adoption(row);
    if (earlier)
      return earlier.eligible && !setupIssue && grants?.includes("workflow:migrate") ? "Adopt policy" : "";
    return !states(row, grants).length ? "" : routed(row, grants) ? "Review task" : "Change status";
  }
  function task(row) {
    if (row.isArchived) return "";
    const earlier = adoption(row);
    if (earlier) return earlier.label;
    const pending = row.metadata?.workflow?.pending?.to;
    const targets = transitions(row).filter((to) => guardFor(row, to)?.decision || (!pending || pending === to) && human(guardFor(row, to)));
    return targets.map(to => {
      const guard = guardFor(row, to);
      if (guard.decision) return [setupIssue, decisionLabels[guard.decision], to].filter(Boolean).join(" · ");
      return [guard.claimMinutes && (setupIssue || reviewSlot(row, guard).label), "To " + to, progress(row, guard)]
        .filter(Boolean).join(" · ");
    }).join(", ");
  }
  function guidance(row, next) {
    const guard = guardFor(row, next);
    const current = row.metadata?.workflow;
    const summary = [];
    if (current?.pending && current.pending.to !== next)
      summary.push(note("This change ends the open review without completing it."));
    if (!guard) return summary;
    const facts = [];
    if (guard.decision) {
      facts.push(detail("Decision", decisionLabels[guard.decision]));
      if (guard.auditEvent) facts.push(detail("Audit event", guard.auditEvent));
      if (recoveryKinds.includes(guard.decision)) summary.push(note(effect[guard.decision]));
      if (creatorDecision(guard.decision)) summary.push(note("Only the record creator can take this step."));
      if (guard.guidance) summary.push(note("After this decision · " + guard.guidance));
      if (["reportFailure", "compensate"].includes(guard.decision))
        facts.push(...receiptFacts(current?.receipt, detail));
      else if (current?.receipt?.reference) facts.push(detail("Previous reference", current.receipt.reference));
    }
    if (guard.claimMinutes) {
      const { assignment, request, delegation } = reviewSlot(row, guard);
      const recent = current?.pending?.claims?.lastDelegation;
      facts.push(detail("Request window", guard.claimMinutes + " min from request"));
      if (assignment) facts.push(detail("Assigned", assignment.reference + " · until " + assignment.until));
      if (request) facts.push(detail("Requested", request.reference + " · until " + request.until));
      if (guard.delegateMinutes) {
        facts.push(detail("Delegation limit", guard.delegateMinutes + " min from offer"));
        if (delegation) {
          facts.push(detail("Applicant request", delegation.reference), detail("Offer", delegation.offered),
            detail("Coordinator", delegation.approved || "Awaiting approval"),
            detail("Offer expires", delegation.until));
        } else if (recent) facts.push(detail(recent.action === "reclaim" ? "Reclaimed" : "Revoked",
          recent.reference + " · " + recent.at));
        else if (assignment && !request)
          summary.push(note("A second qualified reviewer must request this vote before the holder can delegate it."));
      }
      summary.push(note("An independent coordinator needs workflow:assign. The service checks your permissions and expiry when you submit."));
    }
    if (human(guard)) {
      summary.push(note("An independent person must decide. The creator, editor and previous voters cannot review."));
      if (guard.reviewers && current) {
        facts.push(detail(guard.parallel ? "Parallel review" : "In order", progress(row, guard)));
        let waiting = false;
        for (const group of votesFor(row, guard)) {
          const done = group.done >= group.count;
          const stage = done ? "Complete" : waiting && !guard.parallel ? "Later" : "Next";
          facts.push(detail(stage, group.permission + " · " + group.done + "/" + group.count));
          if (!done) waiting = true;
        }
      }
    }
    if (guard.role) facts.push(detail("Required role", guard.role));
    if (guard.permission) facts.push(detail("Permission", guard.permission));
    if (guard.rule) facts.push(detail("Rule", guard.rule));
    for (const [title, key] of [
      ["Evidence", guard.evidence], ["Signature", guard.signature],
      ...(guard.required || []).map((field) => ["Required", field]),
    ]) {
      if (!key) continue;
      const value = Object.hasOwn(row, key) && module.fields.some((f) => f.name === key) ? row[key] : null;
      const visible = value != null && String(value).trim();
      facts.push(detail(title.toLowerCase() === key.toLowerCase() ? title : title + " · " + key, visible
        ? typeof value === "object" ? "Present" : String(value)
        : "Missing or not visible"));
    }
    for (const [title, minutes] of [["Earliest decision", guard.afterMinutes], ["Deadline", guard.withinMinutes]]) {
      if (!minutes) continue;
      let due = "Unavailable";
      try {
        if (current?.enteredAt) due = deadline(current.enteredAt, minutes, policy.calendar);
      } catch { /* Missing or unrecognized dates cannot establish eligibility. */ }
      facts.push(detail(title, due));
    }
    if (guard.escalation) facts.push(detail("After deadline", guard.escalation));
    if (guard.withinMinutes && current?.enteredAt) {
      try {
        const at = new Date().toISOString();
        const left = remainingMinutes(current.enteredAt, guard.withinMinutes + (guard.escalationMinutes || 0), policy.calendar, at);
        if (guard.escalationMinutes)
          facts.push(detail("Late review closes", extensionEnd(current.enteredAt, guard, policy.calendar)));
        facts.push(detail(guard.escalationMinutes ? "Until final limit" : "Until deadline",
          left + " working min, rounded up at " + at));
      } catch { /* The service checks the actual stored clock on submission. */ }
    }
    if (facts.length) summary.push(el("dl", { class: "adm-review-facts" }, ...facts));
    if (guard.evidence || guard.signature)
      summary.push(note("Check these references independently. The service checks that a value is present."));
    return summary;
  }
  function adopt({ row, save, form, confirmChange, keyValue, finish }, earlier) {
    const reason = el("textarea", { maxlength: 512, required: "", rows: 3, autocomplete: "off" });
    const id = row[module.idField];
    const facts = () => [
      keyValue(module.name, id), keyValue("Record version", row.version),
      keyValue("Status", row.status), keyValue("Workflow", earlier.label),
    ];
    const view = form("Adopt workflow policy", [
      ...facts(), note(earlier.message), label("Adoption reason", reason),
      note("Required. This reason is recorded in the audit history. Leave out secrets."),
    ], "Review adoption", async () => {
      const text = reason.value.trim();
      if (!text) throw Object.assign(Error("Enter a reason for adopting this policy."), { invalidControl: reason });
      if (!Number.isSafeInteger(row.version) || row.version < 1)
        throw Error("Reload the record to check its version before continuing.");
      const accepted = await confirmChange("Adopt policy on one record", [
        ...facts(), keyValue("Adoption reason", text),
        note("No vote is recorded. The new workflow applies to later decisions. Reverting the source will not undo this change."),
      ], "Adopt policy");
      if (!accepted || !view.open) return false;
      const result = await save({ status: row.status, version: row.version, reason: text });
      if (!result) return finish();
      const updated = result.body?.data;
      const state = updated?.metadata?.workflow;
      const confirmed = updated?.[module.idField] === id && updated.version === row.version + 1 &&
        updated.status === row.status && state?.version === policy.version && state.migratedFrom === earlier.prior;
      finish(confirmed ? "Policy v" + policy.version + " adopted. Status remains " + row.status + "." :
        "Response received. Check the record’s workflow version.");
    });
    reason.focus();
  }
  function decide(context) {
    const { row, save, form, confirmChange, keyValue, finish, grants, inbox } = context;
    if (!command(row, grants)) return;
    const earlier = adoption(row);
    if (earlier) return adopt(context, earlier);
    const choices = inbox ? inboxTasks(row, grants).map(task => task.to) : states(row, grants);
    if (!choices.length) return context.stale();
    let next = choices.find((to) => to === row.metadata?.workflow?.pending?.to) || choices[0];
    const id = row[module.idField];
    const summary = el("dl", { class: "adm-review-facts" }, detail("Record", id), detail("Current", row.status));
    const fixed = inbox && choices.length === 1;
    if (fixed) summary.append(detail("Next status", next));
    const reason = el("textarea", { maxlength: 512, autocomplete: "off", rows: 3 });
    const reference = el("input", { maxlength: 80, autocomplete: "off", placeholder: "Case.37" });
    const routing = el("div", { class: "adm-guidance adm-review-entry" });
    const entry = el("div", { class: "adm-guidance adm-review-entry" });
    const facts = el("div", { class: "adm-guidance", "aria-live": "polite" });
    const hint = note("");
    hint.id = "decision-hint-" + crypto.randomUUID();
    reason.setAttribute("aria-describedby", hint.id);
    reference.setAttribute("aria-describedby", hint.id);
    const saved = new Map(), references = new Map();
    let selected, submit;
    const select = action => {
      selected = action;
      saved.set(next, action);
      if (submit) submit.disabled = !action;
      if (!action) {
        entry.replaceChildren(note("No review action is available to you on this step. Reopen the record after a request or assignment changes."));
        return;
      }
      if (action !== "vote" || guardFor(row, next)?.decision) {
        hint.textContent = "Required. Use 3 to 80 letters, digits or . _ / - and start with a letter or digit. Leave out secrets.";
        entry.replaceChildren(...(action !== "vote" ? [note(routingText[action])] : []), label("Case reference", reference), hint);
      } else {
        hint.textContent = (reason.required ? "Required. " : "Optional. ") +
          "A reason is saved with this record. Leave out secrets.";
        entry.replaceChildren(...(guardFor(row, next)?.claimMinutes ? [note(routingText.vote)] : []),
          label("Decision reason", reason), hint);
      }
    };
    const update = (to) => {
      if (next !== to) {
        references.set(next, reference.value);
        reference.value = references.get(to) || "";
      }
      next = to;
      const guard = guardFor(row, to);
      const late = timing(row, guard, grants);
      reason.required = !!guard?.reason || !!source?.fields?.some((f) => f.numbering?.voidOn === to);
      routing.replaceChildren();
      if (late?.blocked) {
        selected = undefined;
        if (submit) submit.disabled = true;
        entry.replaceChildren();
      } else if (guard?.claimMinutes) {
        const available = choicesFor(row, guard, grants, inbox);
        const initial = available.includes(saved.get(to)) ? saved.get(to) : available[0];
        if (initial && fixed && available.length === 1) summary.append(detail("Review action", actions[initial]));
        else if (initial) routing.append(label("Review action", picker("Review action",
          Object.fromEntries(available.map(a => [a, actions[a]])), initial, select)));
        select(initial);
      } else select("vote");
      facts.replaceChildren(...(late ? [note(late.message)] : []), ...guidance(row, to));
    };
    update(next);
    const nextStatus = fixed ? null :
      picker("Next status", Object.fromEntries(choices.map(to => {
        const decision = guardFor(row, to)?.decision;
        return [to, decision ? decisionLabels[decision] + " · " + to : to];
      })), next, update);
    const view = form(routed(row, grants) ? "Review task" : "Change status", [
      summary,
      ...(nextStatus ? [label("Next status", nextStatus)] : []),
      routing,
      entry,
      facts,
    ], "Review decision", async () => {
      if (!selected) return false;
      const route = selected !== "vote";
      const guard = guardFor(row, next);
      const decision = guard?.decision && decisionLabels[guard.decision];
      const text = (route || decision ? reference : reason).value.trim();
      if ((route || decision) && !/^[a-zA-Z0-9][a-zA-Z0-9_./-]{2,79}$/.test(text))
        throw Object.assign(Error("Enter a case reference of 3 to 80 characters."), { invalidControl: reference });
      if (!route && !text && reason.required)
        throw Object.assign(Error("Enter a reason for this decision."), { invalidControl: reason });
      if (!Number.isSafeInteger(row.version) || row.version < 1)
        throw Error("Reload the record to check its version before deciding.");
      const late = timing(row, guard, grants);
      if (late?.blocked) throw Error(late.message);
      const vote = !!guard?.reviewers?.length;
      const slot = guard?.claimMinutes && reviewSlot(row, guard);
      if (slot && !choicesFor(row, guard, grants, inbox).includes(selected))
        throw Error("This assignment changed or expired. Reopen the record before acting.");
      const accepted = await confirmChange(decision ? decision + " · 1 " + module.name :
        route ? actions[selected] : vote ? "Record one vote" : "Change one record", [
        keyValue(module.name, id),
        keyValue("Version", row.version),
        keyValue(route ? "Review for" : "Status", row.status + " → " + next),
        ...(late ? [keyValue("Deadline", late.at), keyValue("Escalation permission", guard.escalation)] : []),
        ...(late?.end ? [keyValue("Late review closes", late.end)] : []),
        ...(slot?.assignment ? [keyValue("Current assignment", slot.assignment.reference)] : []),
        ...(slot?.request ? [keyValue("Pending request", slot.request.reference)] : []),
        ...(selected === "delegate" ? [keyValue("Delegation limit", guard.delegateMinutes + " min from offer"),
          note("The request, assignment or workflow deadline may shorten this window.")] : []),
        ...(slot?.delegation ? [keyValue("Applicant request", slot.delegation.reference),
          keyValue("Offer", slot.delegation.offered), keyValue("Approval", slot.delegation.approved || "Pending"),
          keyValue("Expires", slot.delegation.until)] : []),
        keyValue(route || decision ? "Case reference" : "Reason", text || "—"),
        ...(guard?.auditEvent ? [keyValue("Audit event", guard.auditEvent)] : []),
        ...(recoveryKinds.includes(guard?.decision) ? [note(effect[guard.decision])] : []),
        ...(["reportFailure", "compensate"].includes(guard?.decision)
          ? receiptFacts(row.metadata?.workflow?.receipt, keyValue) : []),
        ...(decision && guard.guidance ? [keyValue("Public guidance", guard.guidance)] : []),
        ...(route ? [note(routingText[selected] + " No vote is recorded. Status stays " + row.status + ".")] :
          vote ? [note(progress(row, guard) + " so far. The status changes only after all required votes.")] : []),
        ...(row.metadata?.workflow?.pending && !vote ? [note("This ends the open review.")] : []),
      ], decision || (route ? actions[selected] : vote ? "Record vote" : "Apply status"));
      if (!accepted || !view.open) return false;
      const target = route ? { reviewTask: { action: selected, to: next } } : { status: next };
      const result = await save({ ...target, version: row.version, ...(text ? { reason: text } : {}) });
      if (!result) return finish();
      const updated = result.body?.data;
      let outcome = "Decision received. Check the latest record.";
      if (updated?.[module.idField] === id && updated.version === row.version + 1) {
        if (route && updated.status === row.status && updated.metadata?.workflow?.pending?.to === next)
          outcome = reviewSlot(updated, guard).label + " · No vote recorded. Status remains " + row.status + ".";
        else if (vote && updated.status === row.status && updated.metadata?.workflow?.pending?.to === next)
          outcome = "Vote recorded · " + progress(updated, guard) + ". Status remains " + row.status + ".";
        else if (updated.status === next) outcome = "Status changed to " + next + ".";
      }
      finish(outcome);
    }, { wide: true });
    submit = view.querySelector('button[type="submit"]');
    submit.disabled = !selected;
    view.classList.add("adm-review");
    (nextStatus || routing.querySelector(".picker") || entry.querySelector("input,textarea") || view.querySelector("header button")).focus();
  }
  const held = row => !!adoption(row) || !!row.metadata?.workflow?.pending;
  return { task, command, decide, feedback, held, setupNotice, overdue, identify, inboxItem, inboxHelp,
    hasTasks: hasDecisions || guards.some(human), hasClaims, hasDeadlines, hasDelegation, hasDecisions };
}

export function taskFilter(active, change, workflow) {
  const control = el("div", { class: "views adm-task-filter", role: "group", "aria-label": "Record selection" });
  const modes = [["All records", false]];
  if (workflow.hasClaims) modes.push(["Task inbox", "inbox"]);
  if (workflow.hasTasks) modes.push(["Review tasks", true]);
  if (workflow.hasDeadlines) modes.push(["Overdue", "overdue"]);
  for (const [title, mode] of modes) {
    const option = button(title, null, () => {
      if (active === mode) return;
      active = mode;
      for (const item of control.querySelectorAll(":scope > [aria-pressed]"))
        item.setAttribute("aria-pressed", String(item === option));
      change(mode);
    });
    option.setAttribute("aria-pressed", String(active === mode));
    control.append(option);
  }
  return responsiveChoices(control);
}
