import { transitionsFor } from "./domain.mjs";

export const mapViews = Object.freeze({
  project: "Project architecture",
  api: "API calls",
  events: "Event flows",
  external: "External integrations",
  modules: "Module relationships",
  database: "Database ownership",
  access: "Identity and access",
  workflow: "Workflows",
  deployment: "Deployment units",
  traffic: "Observed traffic",
});

export function inView(lens, edge, observations) {
  switch (lens) {
    case "api":
      return edge.kind === "http" || edge.kind === "rpc";
    case "events":
      return edge.kind === "event";
    case "external":
      return edge.to.startsWith("external:");
    case "database":
      return edge.kind === "data";
    case "modules":
      return edge.kind === "identifier" || !!edge.resource;
    case "access":
      return !!edge.permission;
    case "workflow":
      return !!edge.trigger;
    case "traffic":
      return edge.derived && observations.get(edge.id)?.observed === true;
    default:
      return true;
  }
}

function visitReferences(fields, visit, prefix = "") {
  for (const f of fields) {
    if (f.type === "object" && f.properties) visitReferences(f.properties, visit, prefix + f.name + ".");
    if (!f.arg || (f.type !== "ref" && f.type !== "polymorphicRef")) continue;
    for (const target of f.arg.split(",")) visit(prefix + f.name, target);
  }
}

// Membership is explicit. A stored reference only addresses a module owned
// by the same service, even when another service has the same module name.
export function domainDirectory(a, modules) {
  const resources = new Map(a.resources.map(r => [r.service + "/" + r.name, r]));
  const directory = new Map();
  for (const m of modules) {
    const owner = (m.service || a.services[0].name) + "/";
    const resource = resources.get(owner + m.name);
    const domain = resource?.logicalDomain;
    if (!domain || m.domain === "iam") continue;
    const references = [];
    visitReferences(m.fields, (field, target) => {
      const linked = resources.get(owner + target);
      references.push({ field, target, domain: linked?.logicalDomain, unresolved: !linked });
    });
    if (!directory.has(domain)) directory.set(domain, []);
    directory.get(domain).push({ resource, references });
  }
  return directory;
}

// Use only the current owner's modules. Repeated local names may have unrelated
// definitions, scopes, storage and field identities on another service.
export function summarizeMap(services, modules) {
  const byName = new Map(
    services.map((s) => [s.name, { modules: [], references: [], grants: [], flows: [] }]),
  );
  for (const m of modules) {
    const owner = byName.get(m.service || services[0]?.name);
    if (!owner || m.domain === "iam") continue;
    owner.modules.push(m);
    visitReferences(m.fields, (field, target) => {
      owner.references.push({ module: m.name, field, text: field + " → " + target });
    });
    for (const [action, permission] of Object.entries(m.behavior?.permissions || {}))
      if (typeof permission === "string")
        owner.grants.push({ module: m.name, text: action + " · " + permission });
    for (const [action, rule] of Object.entries(m.behavior?.customActions || {}))
      if (rule.permission) owner.grants.push({ module: m.name, text: action + " · " + rule.permission });
    if (m.statuses?.length)
      for (const [from, targets] of Object.entries(transitionsFor(m)))
        if (targets.length) owner.flows.push({ module: m.name, text: from + " → " + targets.join(", ") });
  }
  return byName;
}

// Integration status comes from the existing signed, managed sender endpoint.
// Keep measurements local to a single read. A disabled or stale definition,
// unknown sender or malformed reply is distinct from a confirmed zero.
const counts = ["sent", "succeeded", "failed", "retried", "pending", "dead", "latencyMs"];
export function decodeTraffic(link, snapshot) {
  if (!link.enabled || snapshot?.service !== link.source || !Array.isArray(snapshot.integrations))
    return null;
  const rows = snapshot.integrations.filter((r) => r.id === link.id);
  const m = rows[0];
  if (
    rows.length !== 1 ||
    m.version !== link.version ||
    m.enabled !== true ||
    !counts.every((k) => Number.isSafeInteger(m[k]) && m[k] >= 0) ||
    m.succeeded + m.failed > m.sent ||
    m.retried > m.sent
  )
    return null;
  const completed = m.succeeded + m.failed;
  return {
    observed: m.sent > 0,
    attempts: m.sent,
    succeeded: m.succeeded,
    failed: m.failed,
    retries: m.retried,
    pending: m.pending,
    dead: m.dead,
    errorRate: completed ? (100 * m.failed) / completed : null,
    latencyMs: completed ? m.latencyMs : null,
    breaker: ["open", "half-open", "closed"].includes(m.breaker) ? m.breaker : null,
  };
}

export async function collectTraffic(links, operate, signal) {
  const groups = new Map();
  for (const link of links) {
    if (!link.enabled) continue;
    if (!groups.has(link.source)) groups.set(link.source, []);
    groups.get(link.source).push(link);
  }
  const queue = groups.entries(),
    readings = new Map();
  async function worker() {
    for (const [source, owned] of queue) {
      if (signal.aborted) return;
      let data;
      try {
        data = await operate(source, { action: "integrationStatus" });
      } catch {
        /* Unavailable remains unknown. */
      }
      if (signal.aborted) return;
      for (const link of owned) readings.set(link.id, decodeTraffic(link, data));
    }
  }
  await Promise.all(Array.from({ length: Math.min(groups.size, 2) }, worker));
  return signal.aborted ? null : readings;
}

// Only a matching live counter can establish zero use of this version.
// Pending first deliveries and retained failed work both rule out inactivity.
export function inactiveDeliveries(links, data) {
  return links.filter(link => {
    const reading = data.get(link.id);
    return link.enabled && reading?.attempts === 0 && reading.pending === 0 && reading.dead === 0;
  });
}

// Resolve only collisions, leaving the rest of a hand-arranged diagram
// intact. Fixed cards have priority, then the current selection. Unrelated
// cards keep their slots before we place anything displaced by that choice.
export function separateOverlaps(boxes) {
  const planned = boxes.slice();
  const occupied = [], pending = [], conflicts = new Set();
  const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x &&
    a.y < b.y + b.h && a.y + a.h > b.y;
  const priority = b => b.pinned ? 0 : b.selected ? 1 : 2;
  const order = boxes.map((_, i) => i).sort((a, b) => priority(boxes[a]) - priority(boxes[b]));
  for (const i of order) {
    const b = boxes[i];
    if (!b.pinned && occupied.some(j => overlaps(b, boxes[j]))) {
      pending.push(i);
      continue;
    }
    if (b.pinned) for (const j of occupied) {
      if (overlaps(b, boxes[j])) conflicts.add(j).add(i);
    }
    occupied.push(i);
  }
  // Project neighbours onto each axis. Sweeping the blocked intervals in
  // both directions gives four clear slots without a pixel-by-pixel search.
  function nearest(b, axis, size, cross, span) {
    const gap = 24;
    const walls = [];
    for (const i of occupied) {
      const other = planned[i];
      if (other[cross] + other[span] + gap <= b[cross] ||
          b[cross] + b[span] + gap <= other[cross]) continue;
      walls.push([other[axis] - b[size] - gap, other[axis] + other[size] + gap]);
    }
    let low = b[axis], high = low;
    for (const [start, end] of walls.sort((a, b) => a[0] - b[0])) {
      if (start < high && end > high) high = end;
    }
    for (const [start, end] of walls.sort((a, b) => b[1] - a[1])) {
      if (start < low && end > low) low = start;
    }
    return [high, low].map(value => ({ ...b, [axis]: value }));
  }
  for (const i of pending) {
    const b = boxes[i];
    const choices = [...nearest(b, "x", "w", "y", "h"), ...nearest(b, "y", "h", "x", "w")];
    const distance = p => Math.abs(p.x - b.x) + Math.abs(p.y - b.y);
    choices.sort((a, b) => distance(a) - distance(b));
    planned[i] = choices.find(p => Math.abs(p.x) <= 1000000 && Math.abs(p.y) <= 1000000) || choices[0];
    occupied.push(i);
  }
  return { planned, conflicts: [...conflicts].sort((a,b) => a - b) };
}
