// Reuse creates a reviewed, independent rule in one service. The source
// policy, guards, automatic enforcement and test fixtures stay with its owner.
import { workflowRuleFields, validateScenarios, validateWorkflowPolicy, transitionsFor, libraryFields, publicationInputs, validateRuleLibrary } from "./domain.mjs";
import { evaluateRulePath } from "../../templates/core/utils/workflow-policy.mjs";
export { scenarioPaths } from "./domain.mjs";

const owner = (design, m) => m.service || design.name;
const visible = (m) => m.domain !== "iam" && !m.lockedViews?.includes("workflow");
const conditionKeys = ["field", "compareField", "withField"];

function visit(condition, each) {
  if (condition.not) return visit(condition.not, each);
  if (condition.all || condition.any) {
    for (const child of condition.all || condition.any) visit(child, each);
    return;
  }
  for (const key of conditionKeys) if (condition[key]) each(condition, key);
}

export function ruleInputs(rule) {
  const names = new Set();
  visit(rule.condition, (condition, key) => names.add(condition[key]));
  return [...names];
}

// A compiler-valid rule can intentionally stop every write. These checks
// are guidance only. They inspect public declarations, never sample data,
// and return clause positions instead of comparison values.
const opposite = {
  eq: "ne", ne: "eq", gt: "lte", gte: "lt", lt: "gte", lte: "gt",
  present: "missing", missing: "present", null: "notNull", absent: "exists",
};
// Bits correspond to absent, null, empty and present. Neither an ordinary
// comparison nor its negation can pass when an operand is absent or null.
const presence = { absent: 1, null: 2, missing: 7, present: 8, exists: 14, notNull: 13, known: 12 };
// A pair has three possible orders: less, equal or greater. Missing facts
// stay unknown under NOT and never add a fourth possible order.
const orders = { lt: 1, eq: 2, gt: 4, lte: 3, ne: 5, gte: 6, beforeNow: 1, afterNow: 4 };
const reversed = { lt: "gt", lte: "gte", gt: "lt", gte: "lte", eq: "eq", ne: "ne" };
const maxAlternatives = 32;

function fixedValue(type, value) {
  if (type === "integer") return BigInt(value);
  if (["decimal", "percentage", "number"].includes(type)) {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole + fraction.padEnd(38, "0"));
  }
  if (["date", "dateOnly", "timestamp"].includes(type)) return Date.parse(value);
  return value;
}

function contradiction(terms, types) {
  const fields = new Map();
  const pairs = new Map();
  for (const entry of terms) {
    const { clause, op, leaf } = entry;
    const field = leaf.field;
    const type = types.get(field);
    const conflict = (cause, items) => ({
      field, cause, clauses: [...new Set(items)].sort((a, b) => a.rule - b.rule || a.condition - b.condition),
    });
    if (entry.order) {
      const peer = leaf.compareField;
      const key = JSON.stringify([field, peer].sort());
      const pair = pairs.get(key) || { mask: field === peer ? 2 : 7, clauses: [] };
      if ((pair.mask & entry.order) !== pair.mask) {
        pair.mask &= entry.order;
        pair.clauses.push(clause);
        if (!pair.mask) return peer
          ? { ...conflict("comparison", pair.clauses), peer }
          : conflict("clock", pair.clauses);
      }
      pairs.set(key, pair);
      continue;
    }
    if (!fields.has(field)) fields.set(field, { mask: 15, requirements: [], excluded: new Map() });
    const state = fields.get(field);
    // An inequality on text may accept an empty string. Treat it as
    // potentially empty, even though equality literals are nonblank.
    const mask = presence[op] ?? (op === "ne" && ["string","text","uuid","enum"].includes(type) ? 12 : 8);
    if ((state.mask & mask) !== state.mask) {
      state.requirements.push(clause);
      state.mask &= mask;
      if (!state.mask) return conflict("presence", state.requirements);
    }
    if (op in presence) continue;
    let value = fixedValue(type, leaf.value);
    const open = (op === "lt" || op === "gt") && type !== "integer";
    if (type === "integer" && op === "lt") value--;
    if (type === "integer" && op === "gt") value++;
    const { low, high, excluded } = state;
    if (op === "ne") excluded.set(value, clause);
    if (["eq","gt","gte"].includes(op) &&
        (!low || value > low.value || (value === low.value && open)))
      state.low = { value, open, clause };
    if (["eq","lt","lte"].includes(op) &&
        (!high || value < high.value || (value === high.value && open)))
      state.high = { value, open, clause };
    if (type === "boolean" && excluded.has("true") && excluded.has("false"))
      return conflict("values", [excluded.get("true"), excluded.get("false")]);
    const { low: a, high: b } = state;
    if (!a || !b) continue;
    if (a.value > b.value || (a.value === b.value && (a.open || b.open)))
      return conflict(typeof value === "string" ? "values" : "bounds", [a.clause,b.clause]);
    if (a.value === b.value && excluded.has(a.value))
      return conflict("values",[a.clause,b.clause,excluded.get(a.value)]);
  }
}

// The caller supplies one rule, or only those that must pass together.
// Never infer a conflict between unrelated, alternative transition guards.
export function ruleConflicts(m, rules, driver) {
  if (!visible(m) || m.iam || m.lockedViews?.includes("rules") || !rules.length) return { state: "incomplete" };
  if (rules.some(r => r.match || r.outcomes)) return { state: "limited" };
  try {
    // Reuse compiler checks while the user edits a draft. The name can
    // still be blank and is not relevant to the condition.
    const previews = rules.map((r,i) => ({ ...r, id: "check" + i }));
    validateWorkflowPolicy(m, { version: 1, rules: previews }, [], undefined, driver);
  } catch {
    return { state: "incomplete" };
  }
  const types = new Map(workflowRuleFields(m, driver).map(f => [f.name, f.type]));
  let limited = false, start, end;
  // Expand only small expressions. De Morgan's laws preserve unknown
  // results under NOT, including nested alternatives with missing facts.
  const combine = (left, right, and) => {
    if (!right || (and ? left.length * right.length : left.length + right.length) > maxAlternatives)
      return null;
    return and ? left.flatMap(a => right.map(b => a.concat(b))) : left.concat(right);
  };
  let paths = [[]];
  for (const [rule, item] of rules.entries()) {
    if (item.start && (!start || item.start > rules[start.rule].start)) start = { rule };
    if (item.end && (!end || item.end < rules[end.rule].end)) end = { rule };
    if (start && end && rules[start.rule].start > rules[end.rule].end)
      return { state: "conflict", cause: "dates", clauses: [start,end] };
    let number = 0;
    function expand(node, negate = false) {
      if (node.not) return expand(node.not, !negate);
      if (node.all || node.any) {
        const and = !!node.all !== negate;
        let group = and ? [[]] : [];
        for (const child of node.all || node.any) {
          group = combine(group, expand(child, negate), and);
          if (!group) return null;
        }
        return group;
      }
      const clause = { rule, condition: ++number };
      if (node.calc) {
        // Ignoring a calculation can only enlarge the set of matches.
        limited = true;
        return [[]];
      }
      if (node.compareField || ["beforeNow","afterNow"].includes(node.op)) {
        // Compare each pair in a consistent direction. Both evaluators use
        // one command time. Never infer an order across different pairs.
        limited = true;
        const reverse = node.compareField && node.compareField < node.field;
        const order = orders[reverse ? reversed[node.op] : node.op];
        const terms = [{ clause, leaf: node, op: "known" }];
        if (node.compareField) terms.push({ clause, leaf: { field: node.compareField }, op: "known" });
        terms.push({ clause, leaf: node, order: negate ? 7 ^ order : order });
        return [terms];
      }
      return [[{ clause, leaf: node, op: negate ? opposite[node.op] : node.op }]];
    }
    paths = combine(paths, expand(item.condition), true);
    if (!paths) return { state: "limited" };
  }
  const conflicts = paths.map(path => contradiction(path, types)).filter(Boolean);
  if (!conflicts.length) return { state: limited ? "limited" : "clear" };
  // Give a shared conflict priority over an already unreachable branch in
  // one rule. Otherwise a suggestion could name the wrong rule to edit.
  const shared = rules.length > 1 && conflicts.find(proof =>
    proof.clauses.some(c => c.rule === 0) && proof.clauses.some(c => c.rule !== 0));
  return {
    state: conflicts.length === paths.length ? "conflict" : "partial",
    total: paths.length, blocked: conflicts.length, limited, ...(shared || conflicts[0]),
  };
}

function shape(f) {
  const context = f.name.startsWith("@") ? f.name.split(".")[0] : "";
  if (context === "@actor" || context === "@command" || f.name === "@previous.status") return f.name;
  const options =
    f.type === "enum"
      ? f.values || f.arg?.split(",").map((s) => s.trim())
      : ["decimal", "percentage"].includes(f.type)
        ? f.arg?.split(",").map(Number) || [f.precision, f.scale || 0]
        : null;
  return JSON.stringify([context, f.type, !!f.array, options]);
}

function policyFor(m) {
  const policy = m.behavior?.workflowPolicy;
  validateWorkflowPolicy(m, policy, transitionsFor(m), m.behavior?.customActions);
  return policy;
}

export function scenarioResult(m, entry) {
  if (!visible(m)) throw Error("Select an editable business module to test its rules.");
  const policy = policyFor(m);
  validateScenarios(m, [entry], policy);
  const rule = policy.rules.find((rule) => rule.id === entry.rule);
  const types = Object.fromEntries(workflowRuleFields(m).map((field) => [field.name, field.type]));
  const { allowed, trace, message, path } = evaluateRulePath(rule, types, entry.facts, entry.at);
  const actual = allowed ? "allow" : "deny";
  const matches = actual === entry.expected && (!entry.expectedPath || entry.expectedPath === path);
  return { actual, matches, trace, message, path };
}

export function eligibleRules(design, target) {
  if (!design.modules.includes(target) || !visible(target)) return [];
  const service = owner(design, target);
  const peers = design.modules.filter((mod) => owner(design, mod) === service);
  const counts = new Map();
  for (const peer of peers) counts.set(peer.name, (counts.get(peer.name) || 0) + 1);
  const architecture = design.architecture;
  const profile = architecture?.services?.find((row) => row.name === service);
  if (profile?.archived) return [];
  const resources = new Map(
    (architecture?.resources || []).filter((row) => row.service === service).map((row) => [row.name, row]),
  );
  const active = (m) => counts.get(m.name) === 1 && !resources.get(m.name)?.archived;
  if (!active(target)) return [];
  const runtime = profile?.runtime || design.runtime;
  const driver = runtime + ":" + (profile?.database || (runtime === "node" ? design.nodeDatabase : design.database));
  const targetFields = workflowRuleFields(target, driver, design);
  if (!targetFields.length) return [];
  const result = [];
  for (const source of peers) {
    if (
      source === target ||
      !visible(source) ||
      !active(source) ||
      !source.behavior?.workflowPolicy?.rules?.length
    )
      continue;
    let policy;
    try {
      policy = policyFor(source);
    } catch {
      // Incomplete drafts and protected conditions cannot become templates.
      continue;
    }
    const fields = new Map(workflowRuleFields(source).map((field) => [field.name, field]));
    const matches = new Map();
    for (const rule of policy.rules) {
      const inputs = [];
      for (const name of ruleInputs(rule)) {
        const field = fields.get(name);
        if (!matches.has(name))
          matches.set(
            name,
            targetFields.filter((candidate) => shape(field) === shape(candidate)).map((f) => f.name),
          );
        inputs.push({ name, type: field.type + (field.array ? "[]" : ""), choices: matches.get(name) });
      }
      result.push({
        service,
        serviceId: profile?.id,
        module: source.name,
        sourceId: resources.get(source.name)?.id,
        target: target.name,
        targetId: resources.get(target.name)?.id,
        version: policy.version,
        inputs,
        rule: structuredClone(rule),
      });
    }
  }
  return result;
}

export function copyRule(design, target, selection, { id, mapping }) {
  const item = eligibleRules(design, target).find(
    (entry) => entry.module === selection?.module && entry.rule.id === selection?.rule?.id,
  );
  if (!item || JSON.stringify(item) !== JSON.stringify(selection))
    throw Error("These modules or rules changed. Reopen the rule library before copying.");
  if (
    !mapping ||
    typeof mapping !== "object" ||
    Array.isArray(mapping) ||
    Object.keys(mapping).length !== item.inputs.length ||
    item.inputs.some(
      ({ name, choices }) => !Object.hasOwn(mapping, name) || !choices.includes(mapping[name]),
    ) ||
    new Set(Object.values(mapping)).size !== item.inputs.length
  )
    throw Error("Map each source field to a distinct compatible public field.");
  const rule = item.rule;
  rule.id = id;
  delete rule.onWrite;
  visit(rule.condition, (condition, key) => {
    condition[key] = mapping[condition[key]];
  });
  const policy = target.behavior?.workflowPolicy || { version: 1 };
  validateWorkflowPolicy(
    target,
    { ...policy, rules: [...(policy.rules || []), rule] },
    transitionsFor(target),
    target.behavior?.customActions,
  );
  return rule;
}

// Published versions have independent expressions and type signatures. A pin
// keeps only an opaque series ID, a version and ordered *local* field names.
// No publisher name, module path or service address can trigger a lookup.
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, ordered(value[k])]),
    );
  return value;
}
const same = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));

function serviceLibrary(design, target) {
  const service = owner(design, target);
  const peers = design.modules.filter((m) => owner(design, m) === service);
  const counts = new Map();
  for (const m of peers) counts.set(m.name, (counts.get(m.name) || 0) + 1);
  const resources = new Map();
  for (const r of design.architecture?.resources || []) {
    if (r.service === service) resources.set(r.name, resources.has(r.name) ? { archived: true } : r);
  }
  const active = (m) =>
    counts.get(m.name) === 1 &&
    !resources.get(m.name)?.archived &&
    visible(m) &&
    !m.iam &&
    !m.lockedViews?.includes("rules");
  if (
    !peers.includes(target) ||
    !active(target) ||
    design.architecture?.services?.some((s) => s.name === service && s.archived)
  )
    return;
  return { service, peers, active, resources };
}

function definition(rule) {
  const copy = structuredClone(rule);
  delete copy.onWrite;
  return copy;
}

function sameDefinition(a, b) {
  // The condition editor groups a lone comparison when it is reopened.
  // Toggling local enforcement alone must not break a pinned definition.
  const ungroup = (r) =>
    !r.match && r.condition.all?.length === 1 ? { ...r, condition: r.condition.all[0] } : r;
  return same(ungroup(a), ungroup(b));
}

export function publicationCandidates(design, m) {
  const library = m.behavior?.ruleLibrary;
  if (library?.releases?.length >= 32 || !serviceLibrary(design, m)) return [];
  let rules;
  try {
    rules = policyFor(m)?.rules || [];
    validateRuleLibrary(m, library);
  } catch {
    return [];
  }
  return rules.filter((source) => {
    if (library?.pins?.some((pin) => pin.id === source.id)) return false;
    const previous = library?.releases?.findLast((r) => r.rule.id === source.id);
    const rule = definition(source);
    if (previous && sameDefinition(previous.rule, rule)) return false;
    try {
      publicationInputs(m, rule);
    } catch {
      return false;
    }
    return true;
  });
}

export function publishRule(design, m, id, series) {
  if (!serviceLibrary(design, m)) throw Error("Choose an active business module to publish a rule.");
  const library = structuredClone(m.behavior?.ruleLibrary || {});
  if (library.pins?.some((p) => p.id === id))
    throw Error("Detach this pinned rule before publishing a new definition.");
  const previous = library.releases?.findLast((r) => r.rule.id === id);
  const source = policyFor(m)?.rules?.find((r) => r.id === id);
  if (!source) throw Error("Choose an existing rule to publish.");
  const rule = definition(source);
  const inputs = publicationInputs(m, rule);
  if (previous && sameDefinition(previous.rule, rule))
    throw Error("This rule is already published. Edit its definition before publishing again.");
  const version = (previous?.version || 0) + 1;
  const key = previous?.series || series || globalThis.crypto.randomUUID().replaceAll("-", "");
  if (
    design.modules.some(
      (peer) =>
        peer !== m &&
        owner(design, peer) === owner(design, m) &&
        peer.behavior?.ruleLibrary?.releases?.some((r) => r.series === key),
    )
  )
    throw Error("This rule history has another publisher in this service. Reconcile its owner first.");
  (library.releases ??= []).push({ series: key, version, rule, inputs });
  validateRuleLibrary(m, library);
  return library;
}

export function availableReleases(design, target) {
  const catalogue = serviceLibrary(design, target);
  if (!catalogue) return [];
  const { service, active, resources } = catalogue;
  const peers = catalogue.peers.filter((m) => m.behavior?.ruleLibrary?.releases?.length);
  const counts = new Map();
  for (const m of peers) {
    if (!Array.isArray(m.behavior.ruleLibrary.releases)) continue;
    for (const key of new Set(m.behavior.ruleLibrary.releases.map((r) => r?.series)))
      counts.set(key, (counts.get(key) || 0) + 1);
  }
  const choices = libraryFields(target);
  const fields = new Map();
  for (const f of choices) {
    const key = shape(f);
    if (!fields.has(key)) fields.set(key, []);
    fields.get(key).push(f.name);
  }
  const result = [];
  for (const m of peers) {
    if (m === target || !active(m)) continue;
    let published;
    try {
      const policy = policyFor(m);
      validateRuleLibrary(m, m.behavior.ruleLibrary);
      published = new Set(policy.rules.map((r) => r.id));
    } catch {
      continue;
    }
    for (const item of [...m.behavior.ruleLibrary.releases].reverse()) {
      if (counts.get(item.series) !== 1 || !published.has(item.rule.id)) continue;
      const inputs = item.inputs.map((f) => ({
        name: f.name,
        type: f.type + (f.array ? "[]" : ""),
        choices: fields.get(shape(f)) || [],
      }));
      const resource = (mod) => resources.get(mod.name)?.id;
      result.push({
        service,
        module: m.name,
        target: target.name,
        sourceId: resource(m),
        targetId: resource(target),
        series: item.series,
        version: item.version,
        inputs,
        rule: structuredClone(item.rule),
      });
    }
  }
  return result;
}

function mapped(item, id, fields) {
  if (
    !Array.isArray(fields) ||
    item.inputs.length !== fields.length ||
    new Set(fields).size !== fields.length ||
    item.inputs.some((f, i) => !f.choices.includes(fields[i]))
  )
    throw Error("Map each input to a distinct compatible public field.");
  const rule = structuredClone(item.rule);
  const names = new Map(item.inputs.map((f, i) => [f.name, fields[i]]));
  visit(rule.condition, (c, key) => (c[key] = names.get(c[key])));
  rule.id = id;
  return rule;
}

export function pinStatus(design, target, id, items = availableReleases(design, target)) {
  const pin = target.behavior?.ruleLibrary?.pins?.find((p) => p.id === id);
  if (!pin) return { state: "detached" };
  const matching = items.filter((item) => item.series === pin.series);
  const old = matching.find((item) => item.version === pin.version);
  if (!old) return { state: "unavailable" };
  const latest = matching[0];
  const local = target.behavior.workflowPolicy?.rules?.find((r) => r.id === id);
  try {
    const original = mapped(old, id, pin.fields);
    if (!local || !sameDefinition(definition(local), original)) return { state: "edited" };
  } catch {
    return { state: "incompatible" };
  }
  const previous = Object.fromEntries(old.inputs.map((input, i) => [input.name, pin.fields[i]]));
  return { state: latest.version > pin.version ? "available" : "current", latest, previous };
}

export function adoptRelease(design, target, selected, { id, mapping, update = false }) {
  const allowed = availableReleases(design, target);
  const item = allowed.find((r) => r.series === selected?.series && r.version === selected?.version);
  if (!item || !same(item, selected))
    throw Error("This release changed or is unavailable. Review the library again.");
  const library = structuredClone(target.behavior?.ruleLibrary || {});
  const policy = structuredClone(target.behavior?.workflowPolicy || { version: 1 });
  const rules = (policy.rules ??= []);
  const index = rules.findIndex((r) => r.id === id);
  if (!update && index >= 0) throw Error("Choose a unique local rule ID.");
  if (update) {
    const status = pinStatus(design, target, id, allowed);
    if (status.state === "edited")
      throw Error("The local rule was edited. Keep it or detach it before importing another version.");
    if (status.state !== "available" || status.latest !== item)
      throw Error("This pin cannot be updated. Reopen the current release.");
  }
  if (
    !mapping ||
    typeof mapping !== "object" ||
    Array.isArray(mapping) ||
    Object.keys(mapping).length !== item.inputs.length
  )
    throw Error("Map each source field once.");
  const fields = item.inputs.map((f) => (Object.hasOwn(mapping, f.name) ? mapping[f.name] : null));
  const rule = mapped(item, id, fields);
  if (update && Object.hasOwn(rules[index], "onWrite")) rule.onWrite = rules[index].onWrite;
  const pin = { id, series: item.series, version: item.version, fields };
  if (update) {
    library.pins[library.pins.findIndex((p) => p.id === id)] = pin;
    rules[index] = rule;
  } else {
    (library.pins ??= []).push(pin);
    rules.push(rule);
  }
  const proposed = { ...target, behavior: { ...target.behavior, workflowPolicy: policy, ruleLibrary: library } };
  policyFor(proposed);
  validateRuleLibrary(proposed, library);
  return { rule, library };
}

export function detachRule(target, id) {
  const library = structuredClone(target.behavior?.ruleLibrary);
  if (!library?.pins?.some((pin) => pin.id === id)) throw Error("Reopen the pinned rule before detaching it.");
  library.pins = library.pins.filter((pin) => pin.id !== id);
  if (!library.pins.length) delete library.pins;
  if (Object.keys(library).length) return library;
}
