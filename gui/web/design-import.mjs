// Staging is deliberately separate from browser storage. Every design must
// validate on its own before another service can satisfy any of its names.
import { readDesign, designBytes, plan, servicePlans, firstServicePort, projectModel, privateMaterial } from "./design.mjs";
import { defaultOperations, documentOperations, permissionOf } from "./domain.mjs";
import naming from "../../templates/core/utils/inflection.js";

// Every input needs at least one distinct service port. The same per-workspace
// byte budget and the full service port check apply after combining.
export const maxDesigns = 65535 - firstServicePort + 1;
const encoder = new TextEncoder();
const check = (value, reason) => {
  if (!value) throw Error(reason);
};
const serviceName = /^[A-Za-z][A-Za-z0-9-]{0,62}$/;
function portable(value, keys) {
  const allowed = keys.split(" ");
  check(
    Object.keys(value).every((k) => allowed.includes(k)),
    "Unsupported settings in this file. Choose a portable design without credentials, file paths or editor locks.",
  );
}
function publicFields(fields) {
  for (const f of fields) {
    portable(f, "type name arg required array options properties numbering");
    if (f.type === "object") publicFields(f.properties);
    else check(f.properties === undefined, "Only an object field can have nested properties.");
  }
}
function inputs(text, defaults) {
  check(
    typeof text === "string" && text.length <= designBytes && encoder.encode(text).length <= designBytes,
    "Choose design files up to 16 MiB in total.",
  );
  try {
    JSON.parse(text, (key, v) => {
      if (
        ["__proto__", "constructor", "prototype"].includes(key) ||
        (typeof v === "string" && privateMaterial.test(v))
      )
        throw Error("Remove credentials and unsupported settings before importing.");
      return v;
    });
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError)
      throw Error("Choose a valid JSON design file.");
    throw error;
  }
  const d = readDesign(text, defaults);
  check(
    !Object.hasOwn(d, "port") && !Object.hasOwn(d, "ports"),
    "Remove explicit port overrides. The workspace assigns unique local ports during review.",
  );
  portable(
    d,
    "version name runtime database nodeDatabase enterprise modules architecture serviceProfiles iam iamRuntime iamDatabase",
  );
  for (const m of d.modules) {
    portable(m, "name domain service fields statuses behavior singular plural");
    check(
      m.domain !== "iam",
      "Use a saved design with an IAM placement. Generated account declarations stay in the source folder.",
    );
    publicFields(m.fields);
  }
  return d;
}

export function stageImport(text) {
  check(projectModel, "Restart the local builder before combining designs.");
  const defaults = [];
  const design = inputs(text, defaults);
  const planned = servicePlans(plan(design));
  design.architecture ??= projectModel.architectureFor(design);
  const ids = new Map(design.architecture.services.map((s) => [s.name, s.id]));
  const services = planned.map((p, i) => ({
    id: ids.get(p.name),
    name: p.name,
    runtime: p.runtime,
    database: p.database,
    identity: p.iam === "embedded",
    dedicated: design.iam === "standalone" && p.name === "identity",
    modules: p.modules.map((m) => m.name),
    port: planned.length > 1 ? firstServicePort + i : null,
  }));
  return { design, services, defaults, bytes: encoder.encode(text).length };
}

function claim(set, id, message) {
  check(!set.has(id), message);
  set.add(id);
}
function checkRoles(groups, sharedIdentity) {
  const seen = new Map();
  for (const d of groups) {
    for (const m of d.modules) {
      const leaf = m.name.split("/").at(-1);
      const entity = naming.normalizeEntityName(leaf, { singular:m.singular, plural: m.plural }).camelSingular;
      const b = m.behavior || {};
      const explicit = [
        ...Object.values(b.permissions || {}),
        ...Object.values(b.customActions || {})
          .map((action) => action.permission)
          .filter(Boolean),
      ];
      const implicit = [...(b.actions || defaultOperations(m)), ...documentOperations(m).map(r => r.name)].map(
        (op) => b.permissions?.[permissionOf(op)] || entity + ":" + permissionOf(op),
      );
      for (const permission of new Set([...implicit, ...explicit])) {
        const key = permission.toLowerCase();
        const previous = seen.get(key);
        const configured = explicit.includes(permission);
        check(
          !previous || previous.design === d || !(configured || previous.configured || sharedIdentity),
          "Permission " +
            permission +
            " overlaps across designs. Assign distinct permissions in the source designs before combining them.",
        );
        if (!previous || configured) seen.set(key, { design: d, configured });
      }
    }
  }
}

export function combineDesigns(entries, { primary, names = {}, name, id = crypto.randomUUID() } = {}) {
  check(
    Array.isArray(entries) && entries.length >= 2 && entries.length <= maxDesigns,
    "Choose at least two designs that fit the available service ports.",
  );
  let remaining = designBytes;
  const inputs = entries.map(({ design }) => {
    const json = JSON.stringify(design);
    check(json.length <= remaining, "Choose design files up to 16 MiB in total.");
    const input = stageImport(json);
    remaining -= input.bytes;
    check(remaining >= 0, "Choose design files up to 16 MiB in total.");
    return input;
  });
  const first =
    primary === undefined ? inputs[0] : inputs.find((row) => row.design.architecture.project.id === primary);
  check(first, "Choose a primary design from the selected files.");
  const ordered = [first, ...inputs.filter((row) => row !== first)];
  const designs = ordered.map((row) => row.design);
  const root = first.design;
  const identity = ordered.filter((row) => row.services.some((s) => s.identity));
  check(
    identity.length <= 1,
    "Supported projects have one identity owner. Remove the second IAM design or change its IAM placement first.",
  );
  check(
    !identity.length || identity[0] === first,
    "Choose the design that owns identity as primary to keep its IAM placement.",
  );
  check(
    designs.every(
      (d) =>
        d.enterprise === root.enterprise &&
        (!root.enterprise || (d.database === root.database && d.runtime === root.runtime)),
    ),
    "Choose compatible enterprise and identity settings. Enterprise services share one runtime and database type.",
  );
  const ids = new Set([id]),
    contracts = new Set(),
    requirements = new Set(),
    owners = new Set();
  for (const d of designs) {
    const a = d.architecture;
    for (const item of [a.project, ...a.services, ...a.resources, ...(a.relations || [])])
      claim(
        ids,
        item.id,
        "A repeated project or resource identity was found. Remove duplicate files or use independently created designs.",
      );
    for (const item of a.services) owners.add(item.id);
    for (const link of a.integrations)
      claim(
        contracts,
        link.id,
        "Contract " + link.id + " is repeated. Version or rename it in a source design.",
      );
    for (const r of a.requirements)
      claim(
        requirements,
        r.id,
        "Requirement " + r.id + " is repeated. Assign a unique ID in a source design.",
      );
  }
  check(
    Object.keys(names).every((key) => owners.has(key)),
    "Unknown service owner. Return to the selected files.",
  );
  const assigned = new Set();
  const profiles = [],
    modules = [],
    report = new Map();
  const graph = {
    version: 1,
    project: {
      ...root.architecture.project,
      id,
      profile: "distributed",
      name: name ?? root.architecture.project.name + " workspace",
    },
    services: [],
    resources: [],
    integrations: [],
    requirements: [],
  };
  let base,
    bottom = 0;
  // Single-service starter designs all have the same origin. Use the normal
  // map layout for a batch of those, keeping authored group geometry intact.
  const start = projectModel.position(0);
  const grid =
    ordered.length > 3 &&
    ordered.every(
      ({
        design: {
          architecture: { services },
        },
      }) => services.length === 1 && services[0].x === start.x && services[0].y === start.y,
    );
  const columns = Math.min(10, Math.ceil(Math.sqrt(ordered.length)));
  const duplicates = new Map();
  for (const { design: d, services } of ordered) {
    const a = d.architecture;
    const rename = new Map();
    for (const owner of services) {
      const target = Object.hasOwn(names, owner.id) ? names[owner.id] : owner.name;
      check(
        typeof target === "string" && serviceName.test(target),
        "Start each service name with a letter and use up to 63 letters, numbers or hyphens.",
      );
      if (owner.dedicated) check(target === owner.name, "Keep the standalone identity service name.");
      if (target !== owner.name)
        check(
          !a.integrations.some((link) => link.source === owner.name || link.target === owner.name),
          "A versioned contract uses " +
            owner.name +
            ". Keep its service name or revise the source contract first.",
        );
      claim(
        assigned,
        target.toLowerCase(),
        "Service name " + target + " is repeated. Rename one of these services.",
      );
      if (!base) base = target;
      if (!owner.dedicated && target !== base) {
        check(
          owner.modules.length,
          "Add a business module to " + owner.name + " before importing it as an independent service.",
        );
        if (!root.enterprise)
          profiles.push({ name: target, runtime: owner.runtime, database: owner.database });
      }
      rename.set(owner.name, target);
      report.set(target, { ...owner, name: target, original: owner.name, oldPort: owner.port });
    }
    const offset = Math.max(0, bottom - a.services.reduce((v, s) => Math.min(v, s.y), Infinity));
    const units = new Map();
    for (const service of a.services) units.set(service.unit,(units.get(service.unit)||0)+1);
    for (const service of a.services) {
      const alias = rename.get(service.name);
      const mapped = { ...service, name: alias, y: service.y + offset };
      if (grid) Object.assign(mapped, projectModel.position(graph.services.length, columns));
      check(
        mapped.y <= 1000000,
        "Move the services nearer the top of the canvas before combining these layouts.",
      );
      if (service.label === service.name) mapped.label = alias;
      // A group can be intentionally named for one of its owners. Renaming
      // that owner must not strand the other members in a different group.
      if (service.unit === service.name && units.get(service.unit)===1) mapped.unit = alias;
      graph.services.push(mapped);
      bottom = Math.max(bottom, mapped.y + 195);
    }
    graph.resources.push(...a.resources.map((m) => ({ ...m, service: rename.get(m.service) })));
    graph.requirements.push(...a.requirements.map((r) => ({ ...r, service: rename.get(r.service) })));
    graph.integrations.push(...a.integrations);
    if (a.relations) (graph.relations ??= []).push(...a.relations);
    for (const m of d.modules) {
      const service = rename.get(m.service || d.name);
      check(service, "A module has no owner. Repair the source design first.");
      const owners = duplicates.get(m.name.toLowerCase()) || [];
      owners.push(service);
      duplicates.set(m.name.toLowerCase(), owners);
      const copy = { ...m, service };
      if (service === base) delete copy.service;
      modules.push(copy);
    }
  }
  checkRoles(designs, !!identity.length || root.enterprise);
  const design = { ...root, name: base, modules, architecture: graph };
  if (profiles.length) design.serviceProfiles = profiles;
  else delete design.serviceProfiles;
  const result = readDesign(JSON.stringify(design));
  const services = servicePlans(plan(result)).map((s, i) => ({
    ...report.get(s.name),
    port: firstServicePort + i,
  }));
  check(
    services.length === assigned.size,
    "A service would be lost. Review the source owners and IAM placements.",
  );
  return { design: result, services, duplicates: [...duplicates].filter(([, v]) => v.length > 1) };
}
