// Recovery is explicitly per subscribed record. Never trust caller-supplied event
// lists or read a database from the console. The service authorizes every view.
// Persist only one-way delivery markers. Details require another approved read.
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const { normalizeEntityName } = require("../templates/core/utils/inflection");

const hash = (value) => createHash("sha256").update(value).digest("hex");
const actions = ["CREATED", "UPDATED", "ARCHIVED", "RESTORED", "STATUS_CHANGED"];
const marker = (module, digest, name) => hash(JSON.stringify(["live", module, digest, name]));
const fail = (msg) => {
  throw new UserError(msg);
};
const limit = 4096;
// Older receipts are never discarded while events remain eligible. Advance
// the whole window on overflow, so expired identities cannot be replayed.
function windowFor(source) {
  return { source, since: Date.now(), seen: {} };
}
function eligible(data, source, module) {
  return (
    source &&
    source === data.notices?.source &&
    data.events.includes("domain") &&
    (!data.eventModules?.length || data.eventModules.includes(module))
  );
}
function live(data, source, module, id, name) {
  if (!eligible(data, source, module) || typeof id !== "string" || !/^[a-z0-9_-]{16,128}$/i.test(id))
    return true;
  // Custom notifications can share an entity with its lifecycle event.
  if (!actions.some((action) => name.endsWith("_" + action))) return true;
  const key = marker(module, hash(id), name);
  if (data.notices.seen[key]) return false;
  if (Object.keys(data.notices.seen).length >= limit) data.notices = windowFor(source);
  data.notices.seen[key] = "live";
  return true;
}

function plan(data, source, options, matches) {
  const { owner, group, domain, events, go, version } = options;
  if (!eligible(data, source, group.name) || !owner || data.version !== version)
    fail("Reopen the subscribed record and check the current database, session and subscription.");
  if (!group.idField?.endsWith("Id") || domain === "iam") fail("Select an audited business module.");
  // Journal entries in Node use entity names. The published event includes
  // the optional domain. Only established record lifecycle actions qualify.
  const entity = normalizeEntityName(group.idField.slice(0, -2)).eventPrefix;
  const qualifier = domain && normalizeEntityName(domain).eventPrefix;
  const prefix = qualifier && qualifier !== entity ? qualifier + "_" + entity : entity;
  const names = new Map(
    actions.map((action) => [(go ? prefix : entity) + "_" + action, prefix + "_" + action]),
  );
  const notices = structuredClone(data.notices);
  const result = [];
  for (const event of events) {
    const name = names.get(event.action);
    const stamp = Date.parse(event.at);
    if (!name || !matches(name, group.name) || stamp <= notices.since || stamp > Date.now()) continue;
    const key = marker(group.name, event.event, name);
    const subject = hash(JSON.stringify([owner, key]));
    const delivery =
      notices.seen[key] === "live" ? "Live" : notices.seen[subject] ? "Recovered earlier" : "Recovered now";
    if (delivery === "Recovered now") {
      notices.seen[key] = "private";
      notices.seen[subject] = "viewed";
    }
    result.push({ name, at: event.at, delivery });
  }
  if (Object.keys(notices.seen).length > limit)
    fail("Recovery history is full. Save a new subscription window before the next check.");
  return {
    notices,
    result: { since: notices.since, events: result.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) },
  };
}
module.exports = { windowFor, live, plan };
