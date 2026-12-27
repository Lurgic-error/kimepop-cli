// A managed workflow document is a local proposal. Scope and action ownership
// are always recomputed from source. Only its graph and policy are writable.
const { createHash } = require("node:crypto");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");

class WorkflowError extends UserError {}
function reject(message) {
  throw new WorkflowError(message);
}
function hash(parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
function ownerNames(current, target, from) {
  return current.customActions
    .filter((a) => a.to?.includes(target) && (from === undefined || !a.from?.length || a.from.includes(from)))
    .map((a) => a.name)
    .sort();
}

function document({ root, key, current, before, source, files }) {
  const raw = files.get(source.rel).data;
  const managed = current.statuses.filter((status) => current.managedStatuses.includes(status));
  const owners = Object.fromEntries(
    managed.map((status) => [status, ownerNames(current, status)]).filter(([, actions]) => actions.length),
  );
  return {
    format: "kimepop.workflow.v1",
    runtime: "node",
    service: before.info.project,
    module: key,
    revision: hash([root, source.rel, createHash("sha256").update(raw).digest("hex")]),
    initial: current.initialStatus || current.statuses[0],
    statuses: current.statuses,
    managed,
    owners,
    transitions: current.transitions ?? null,
    workflowPolicy: current.workflowPolicy ?? null,
  };
}
function edge({ current, key }, from, to) {
  const { statuses, transitions, managedStatuses, workflowPolicy } = current;
  if (
    !statuses.includes(from) ||
    !statuses.includes(to) ||
    (from !== to && transitions && !transitions[from]?.includes(to))
  )
    reject("Transition absent from this module’s graph.");
  return {
    module: key,
    from,
    to,
    changeStatus: current.actions.includes("changeStatus") && !managedStatuses.includes(to),
    actions: ownerNames(current, to, from),
    guard: workflowPolicy?.guards?.find((g) => g.from === from && g.to === to) ?? null,
    policyVersion: workflowPolicy?.version ?? 0,
    runtimeAuthorizationRequired: true,
  };
}
function blocked() {
  reject(
    "Keep existing rules, guards, calendars, decisions and action ownership. Review wider changes in the original source.",
  );
}
function protectPolicy(before, after, graphChanged) {
  if (same(before, after) && (!before || !graphChanged)) return;
  const version = before?.version ?? 0;
  if (
    !after ||
    !Number.isSafeInteger(after.version) ||
    after.version <= version ||
    (after.migrateFrom !== undefined && after.migrateFrom !== version)
  )
    reject("Increase the policy version. Only the previous version may be proposed for explicit migration.");
  if (!before) return;
  if (before.finalStatuses && !same(before.finalStatuses, after.finalStatuses)) blocked();
  if (
    !same(before.calendar, after.calendar) &&
    (before.calendar || before.guards?.some((g) => g.afterMinutes || g.withinMinutes))
  )
    blocked();
  for (const rule of before.rules || [])
    if (
      !same(
        rule,
        after.rules?.find((r) => r.id === rule.id),
      )
    )
      blocked();
  for (const previous of before.guards || []) {
    const next = after.guards?.find((g) => g.from === previous.from && g.to === previous.to);
    if (!next) blocked();
    // Additional requirements narrow a guard. Reordering its approvals,
    // delegating them or changing their meaning needs an authored review.
    for (const [key, value] of Object.entries(previous)) {
      if (key === "required") {
        if (!value.every((v) => next.required?.includes(v))) blocked();
      } else if (!same(value, next[key])) blocked();
    }
    for (const key of [
      "decision",
      "auditEvent",
      "parallel",
      "delegateMinutes",
      "escalation",
      "escalationMinutes",
    ])
      if (!same(previous[key], next[key])) blocked();
  }
}
function reachable(current, graph) {
  const found = new Set([current.initialStatus || current.statuses[0]]);
  for (const from of found) {
    for (const to of graph?.[from] ?? current.statuses) {
      if (
        (current.actions.includes("changeStatus") && !current.managedStatuses.includes(to)) ||
        ownerNames(current, to, from).length
      )
        found.add(to);
    }
  }
  return found;
}
function proposal(context, proposed) {
  const before = document(context);
  const { transitions, workflowPolicy } = proposed;
  if (
    transitions === undefined ||
    workflowPolicy === undefined ||
    !same({ ...before, transitions, workflowPolicy }, proposed)
  )
    reject("The managed workflow scope changed. Use a fresh workflow show --managed document.");
  if (transitions === null) {
    if (before.transitions !== null) blocked();
  } else {
    if (
      !transitions ||
      Array.isArray(transitions) ||
      typeof transitions !== "object" ||
      Object.keys(transitions).length !== before.statuses.length
    )
      reject("Include every declared state. Use an empty list for each terminal state.");
    for (const from of before.statuses) {
      const list = transitions[from];
      if (
        !Array.isArray(list) ||
        new Set(list).size !== list.length ||
        list.some(
          (to) =>
            !before.statuses.includes(to) ||
            (to !== from && before.transitions && !before.transitions[from].includes(to)),
        )
      )
        reject("Keep every transition within the existing graph and omit duplicate destinations.");
    }
  }
  const graphChanged = !same(before.transitions, transitions);
  if (graphChanged) {
    const remaining = reachable(context.current, transitions);
    for (const state of reachable(context.current, before.transitions))
      if (!remaining.has(state)) reject("Keep a path to every previously reachable state.");
  }
  protectPolicy(before.workflowPolicy, workflowPolicy, graphChanged);
  return { before, after: proposed, changed: !same(before, proposed) };
}

function review(context, bytes, next, changes) {
  const { root, key, folder, revision, stamp } = context;
  const digest = (data) => createHash("sha256").update(data).digest("hex");
  const approval = hash([
    "workflow.set.v1",
    root,
    String(folder.dev),
    String(folder.ino),
    key,
    revision,
    stamp,
    digest(bytes),
    digest(next.data),
  ]);
  return { ...changes, approval, file: context.source.rel };
}

module.exports = { WorkflowError, reject, document, edge, proposal, review };
