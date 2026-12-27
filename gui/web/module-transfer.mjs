// A local draft has no access to a source folder or database. Work only on
// the selected service's exact modules. Never resolve a same-named foreign
// resource as a replacement for an omitted dependency.
import { plan, projectModel, pruneProfiles } from "./design.mjs";
const owns = (d, m) => m.service || d.name;
const check = (ok, reason) => {
  if (!ok) throw Error(reason);
};
const family = (m, name) => !name || m.name === name || m.name.startsWith(name + "/");

function dependencies(m, visit) {
  function inspect(fields, prefix) {
    for (const f of fields) {
      const path = prefix + "." + f.name;
      if (f.type === "object" && f.properties) inspect(f.properties, path);
      if (["ref", "polymorphicRef"].includes(f.type)) visit(f, path);
    }
  }
  inspect(m.fields, m.name);
}
function declaredPermissions(m) {
  return [
    ...Object.values(m.behavior?.permissions || {}),
    ...Object.values(m.behavior?.customActions || {}).map((a) => a.permission),
    m.domain,
  ].filter(Boolean);
}

export function reviewTransfer(
  design,
  { source, target, module, copy = false, create = false, prefix = "" },
) {
  check(projectModel, "Restart the builder to review ownership.");
  check(
    [source, target].every((n) => typeof n === "string" && /^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(n)),
    "Use a service name starting with a letter, up to 63 letters, numbers and hyphens.",
  );
  check(source.toLowerCase() !== target.toLowerCase(), "Choose a different service.");
  check(
    (module === undefined && copy && create) ||
      (typeof module === "string" && /^[A-Za-z][A-Za-z0-9]{0,62}$/.test(module)),
    "Select a top-level business module. Child modules stay with their parent.",
  );
  check(
    prefix === "" || (copy && typeof prefix === "string" && /^[A-Za-z][A-Za-z0-9]{0,61}$/.test(prefix)),
    "Use a short prefix starting with a letter.",
  );
  const owners = projectModel.ownersOf(design);
  const from = owners.find((s) => s.name === source);
  const to = owners.find((s) => s.name === target);
  check(from, "Choose an existing source service.");
  if (create)
    check(
      !owners.some((s) => s.name.toLowerCase() === target.toLowerCase()),
      "A service already uses that name.",
    );
  else check(to, "Choose an existing destination service.");
  check(
    ![source, target].some((name) => name === "identity" && design.iam === "standalone"),
    "The identity service is reserved for accounts and roles.",
  );
  const scope = design.modules.filter((m) => owns(design, m) === source);
  const members = scope.filter((m) => family(m, module));
  check(
    members.length && (!module || members.some((m) => m.name === module)),
    "Choose a module owned by " + source + ".",
  );
  check(
    members.every((m) => m.domain !== "iam"),
    "Identity modules must stay under IAM management.",
  );
  const selected = new Set(members.map((m) => m.name));
  const rename = (name) =>
    prefix
      ? name
          .split("/")
          .map((part) => prefix + part[0].toUpperCase() + part.slice(1))
          .join("/")
      : name;
  const names = members.map((m) => rename(m.name));
  const targetNames = new Set(to?.owns.map((n) => n.toLowerCase()));
  for (const name of names)
    check(
      !targetNames.has(name.toLowerCase()),
      target + " already owns " + name + ". Choose a different destination or use a unique copy prefix.",
    );
  const a = projectModel.architectureFor(structuredClone(design));
  check(
    !a.services.some((s) => (s.name === source || s.name === target) && s.archived),
    "Restore the archived service before changing ownership.",
  );
  const matched = a.resources.filter((m) => m.service === source && selected.has(m.name));
  check(!matched.some((m) => m.archived), "Restore the archived modules before changing ownership.");
  const assignments = new Map(matched.filter(m => m.logicalDomain).map(m => [rename(m.name), m.logicalDomain]));
  if (assignments.size && !create) {
    const available = new Set(a.services.find(s => s.name === target)?.domains);
    for (const domain of assignments.values())
      check(available.has(domain), "Add the logical domain "+domain+" to "+target+
        " in Project catalogue or clear the module assignment first.");
  }
  const resourceIds = new Set(matched.map((m) => m.id));
  const contracts = [
    ...a.integrations.filter(
      (c) =>
        (c.source === source && selected.has(c.sourceModule)) ||
        (c.target === source && selected.has(c.targetModule)),
    ),
    ...a.requirements.filter((r) => r.service === source && selected.has(r.module)),
    ...(a.relations || []).filter((r) => resourceIds.has(r.resource)),
  ].map((c) => c.id);
  if (!copy)
    check(
      !contracts.length,
      "Reassign or retire the linked contracts and requirements first · " + contracts.join(", "),
    );
  const kept = [],
    internal = [];
  for (const m of scope)
    dependencies(m, (f, path) => {
      const included = selected.has(m.name);
      for (const name of (f.arg || "").split(",")) {
        const linked = selected.has(name);
        if (!included && !linked) continue;
        if (included && linked) internal.push(path + " → " + name);
        else if (copy && !included) kept.push(path + " → " + name);
        else
          throw Error(
            path +
              " links to " +
              name +
              ". Keep both modules in one service or replace the reference with an API contract.",
          );
      }
    });
  if (copy && (design.iam === "standalone" || design.iam === "embedded" || design.enterprise)) {
    const conflicts = members.flatMap((m) => declaredPermissions(m));
    const taken = new Set(design.modules.map((m) => m.name.split("/").at(-1).toLowerCase()));
    for (const name of names) if (taken.has(name.split("/").at(-1).toLowerCase())) conflicts.push(name);
    check(
      !conflicts.length,
      "Shared permissions would overlap · " +
        [...new Set(conflicts)].join(", ") +
        ". Use distinct module names and review explicit permission mappings first.",
    );
  }
  const next = structuredClone(design);
  if (create) {
    const profile = next.serviceProfiles?.find((s) => s.name === source);
    if (profile) next.serviceProfiles.push({ ...profile, name: target });
  }
  if (copy) {
    for (const m of structuredClone(members)) {
      m.name = rename(m.name);
      dependencies(m, (f) => {
        f.arg = f.arg
          .split(",")
          .map((n) => (selected.has(n) ? rename(n) : n))
          .join(",");
      });
      if (target === design.name) delete m.service;
      else m.service = target;
      next.modules.push(m);
    }
  } else {
    for (const m of next.modules)
      if (owns(next, m) === source && selected.has(m.name)) {
        if (target === design.name) delete m.service;
        else m.service = target;
      }
    for (const m of matched) m.service = target;
    pruneProfiles(next);
  }
  next.architecture = projectModel.architectureFor({ ...next, architecture: a });
  if (assignments.size) {
    if (create) next.architecture.services.find(s => s.name === target).domains = [...new Set(assignments.values())];
    // Copies get fresh resource IDs. Carry only the domain of each exact source.
    if (copy) for (const resource of next.architecture.resources)
      if (resource.service === target && assignments.has(resource.name))
        resource.logicalDomain = assignments.get(resource.name);
  }
  const result = projectModel.ownersOf(next);
  const destination = result.find((s) => s.name === target);
  check(destination, "The destination service is missing.");
  // Validate the real typed module declarations, including indirect references,
  // permission constraints, mixed runtimes and route collisions.
  plan(next);
  return {
    next,
    source: from,
    destination,
    names,
    copy,
    create,
    kept,
    internal,
    contracts,
    removesService: !result.some((s) => s.name === source),
    counts: { fields: members.reduce((sum, m) => sum + m.fields.length, 0), modules: members.length },
  };
}
