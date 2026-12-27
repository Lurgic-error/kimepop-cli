// Optional local compatibility benchmark. This code never runs a reference
// project's scripts or opens its environment, processes or databases.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual: same } = require("node:util");
const { createHash } = require("node:crypto");

function check(yes, why) {
  if (!yes) throw new Error(why);
}

function loadJSON(base, hashes = new Map()) {
  const root = fs.realpathSync(base);
  return (name) => {
    const parts = name.split("/");
    let p = root;
    for (const [i, part] of parts.entries()) {
      check(part && part !== "." && part !== ".." && !part.includes("\\"), "Invalid benchmark path.");
      p = path.join(p, part);
      const info = fs.lstatSync(p);
      if (i < parts.length - 1) {
        check(info.isDirectory(), "Reference directories cannot be links.");
        continue;
      }
      check(
        info.isFile() && info.nlink === 1 && info.size <= 16 * 1024 * 1024 && fs.realpathSync(p) === p,
        "Expected a small regular reference file.",
      );
      const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const st = fs.fstatSync(fd);
        check(
          st.ino === info.ino && st.dev === info.dev && st.size === info.size,
          "The reference changed while opening.",
        );
        const raw = fs.readFileSync(fd);
        check(raw.length === info.size, "The reference changed while reading.");
        const digest = createHash("sha256").update(raw).digest("hex");
        if (hashes.has(name))
          check(hashes.get(name) === digest, "Reference changed. Discard this comparison.");
        hashes.set(name, digest);
        return JSON.parse(raw, (key, value) => {
          check(!["__proto__", "constructor", "prototype"].includes(key), "Unsupported input key.");
          return value;
        });
      } finally {
        fs.closeSync(fd);
      }
    }
  };
}

// Input-specific convention for splitting a catalogue only. Require an exact
// declared group and a unique case boundary. This never infers a service call.
function domainOf(name, domains, group) {
  const matches = domains.filter(
    ([code, , owner]) =>
      owner === group &&
      /^[A-Z]+$/.test(code) &&
      name.startsWith(code.toLowerCase()) &&
      /^[A-Z]/.test(name.slice(code.length)),
  );
  check(matches.length === 1, "Missing or ambiguous logical domain.");
  return matches[0][0];
}

// The reference input has a separate, checked ownership register and unique
// module names. Ordinary projects must use the developer's explicit choices.
function applyDomainRegister(architecture, pilot, ownership) {
  const services = new Map(architecture.services.map(s => [s.name, new Set(s.domains)]));
  for (const resource of architecture.resources) {
    if (resource.service === pilot) continue;
    const domain = ownership.get(resource.name);
    check(services.get(resource.service)?.has(domain), "Missing registered domain for this owner.");
    resource.logicalDomain = domain;
  }
}

function countEvidence(ops, evidence) {
  const keys = new Set(ops.map((x) => x.key));
  check(keys.size === ops.length && Object.keys(evidence).length === keys.size, "Mismatched operation set.");
  let total = 0;
  for (const key of keys) {
    const row = evidence[key];
    check(
      row &&
        Object.entries(row).every(
          ([code, n]) => /^[1-5]\d\d$/.test(code) && Number.isSafeInteger(n) && n >= 0,
        ),
      "Invalid response count.",
    );
    check(
      row[401] > 0 && row[403] > 0 && Object.keys(row).some((k) => k[0] === "2" && row[k] > 0),
      "A denial or success is missing.",
    );
    for (const n of Object.values(row)) total += n;
  }
  return total;
}

function confirmScenarios(ops, checks) {
  const expected = new Map(ops.map((op) => [op.id, op.key]));
  const names = new Set(),
    seen = new Set();
  for (const row of checks) {
    check(
      expected.get(row.Operation) === row.Method + " " + row.Route && row.Case && !names.has(row.Case),
      "Check the scenario ID, method and path.",
    );
    check(
      row.Verdict === "Pass" && Number.isInteger(row.Expected) && row.Expected === row.Actual,
      "Scenario outcome differs.",
    );
    names.add(row.Case);
    seen.add(row.Operation);
  }
  check(seen.size === ops.length, "Missing operation coverage.");
  return checks.length;
}

function only(o, props) {
  const keys = new Set(props.split(" "));
  check(
    o && Object.getPrototypeOf(o) === Object.prototype && Object.keys(o).every((k) => keys.has(k)),
    "Unexpected configuration in a reference design.",
  );
}
function verifiedDesign(d) {
  only(d, "version name runtime database nodeDatabase enterprise modules");
  check(d.version === 1 && d.runtime === "go" && d.enterprise === false, "Unsupported reference design.");
  for (const m of d.modules) {
    only(m, "name domain fields statuses lockedViews behavior");
    if (m.lockedViews)
      check(
        m.lockedViews.every((view) => view === "endpoints"),
        "Unrecognized editor lock.",
      );
    if (m.behavior) {
      only(m.behavior, "transitions");
      for (const [state, targets] of Object.entries(m.behavior.transitions))
        check(
          m.statuses.includes(state) && targets.every((s) => m.statuses.includes(s)),
          "Invalid transition.",
        );
    }
    for (const f of m.fields) {
      only(f, "name type arg required array options");
      if (f.options) {
        only(f.options, "min max minLength maxLength");
        check(Object.values(f.options).every(Number.isFinite), "Unsupported field options.");
      }
    }
  }
  check(
    !/-----BEGIN|:\/\/|bearer\s|(?:password|secret|access_token|credential)\s*[:=]/i.test(JSON.stringify(d)),
    "Remove private values before testing.",
  );
  return structuredClone(d);
}

async function reference(root) {
  const { projectModel, readDesign, servicePlans, plan } = await import("../../gui/web/design.mjs");
  const hashes = new Map(),
    read = loadJSON(root, hashes);
  const recorded = (name) => read("docs/acceptance/2026-12-24/" + name + ".json");
  const manifest = read("services.json"),
    src = ".reg-core/PURA/",
    members = manifest.services;
  check(same(read(src + "services.json"), manifest), "Reference manifests differ.");
  const acceptance = recorded("manifest"),
    workspace = recorded("workspace"),
    { services: domains, operations, pilot } = acceptance;
  const spec = read("docs/catalogue.openapi.json");
  check(same(domains, workspace.serviceRegister), "Catalogue groupings differ.");
  check(
    members.length === 11 &&
      members[0].name === "reg-core" &&
      domains.length === 37 &&
      new Set(domains.map((r) => r[0])).size === 37,
    "Expected the eleven-member, 37-domain reference.",
  );
  const counts = {
    services: members.length,
    domains: domains.length,
    groups: new Set(domains.map((r) => r[2])).size,
    paths: Object.keys(spec.paths).length,
    operations: operations.length,
    gated: operations.filter((o) => o.signer !== "None").length,
    pilot: pilot.length,
  };
  let endpoints = 0;
  for (const ops of Object.values(spec.paths))
    endpoints += Object.keys(ops).filter((method) =>
      /^(post|put|get|patch|delete|head|options|trace)$/.test(method),
    ).length;
  check(endpoints === operations.length, "The recorded and documented API sets differ.");
  for (const op of operations) {
    const [method, p] = op.key.split(" ");
    const doc = spec.paths[p]?.[method.toLowerCase()];
    check(
      doc &&
        doc.operationId === op.id &&
        doc.tags[0] === op.service.toLowerCase() &&
        doc["x-role"] === op.role &&
        doc["x-group"] === op.group &&
        domains.some(([code, , group]) => code === op.service && group === op.group),
      "Stale operation evidence.",
    );
  }
  const denied = recorded("anon");
  check(
    Object.keys(denied).length === pilot.length &&
      pilot.every(([, , method, p]) => denied[method + " " + p] === 401),
    "Check anonymous pilot outcomes.",
  );
  counts.responses = countEvidence(operations, recorded("evidence"));
  counts.previousResponses = countEvidence(operations, read("docs/PURA-API-RESULTS.json"));
  const grouped = recorded("scenarios"),
    independent = recorded("members");
  counts.scenarios = confirmScenarios(operations, grouped);
  check(
    confirmScenarios(operations, independent) === counts.scenarios &&
      same(new Set(grouped.map((x) => x.Case)), new Set(independent.map((x) => x.Case))) &&
      counts.responses === acceptance.total &&
      counts.scenarios === acceptance.scenarios,
    "Different scenario sets.",
  );
  const specHashes = new Map(),
    specPaths = new Map(),
    ownership = new Map();
  const inputs = members.map((owner, i) => {
    check(
      /^[a-z][a-z0-9-]*$/.test(owner.name) &&
        owner.database === "postgres" &&
        owner.runtime === "go" &&
        owner.identity === false,
      "Unexpected runtime or identity boundary.",
    );
    const d = verifiedDesign(
      read(
        i ? "designs/pura-local-" + String(i).padStart(2, "0") + ".kimepop.json" : "reg-core.kimepop.json",
      ),
    );
    check(
      d.database === owner.database &&
        same(
          d.modules.map((m) => m.name),
          owner.owns,
        ),
      "Reference module ownership changed.",
    );
    for (const m of d.modules) {
      check(
        /^[a-zA-Z][a-zA-Z0-9]*$/.test(m.name) && !ownership.has(m.name),
        "A reference owner is ambiguous.",
      );
      ownership.set(m.name, i ? domainOf(m.name, domains, i) : "reg-core");
      const name =
        src + "services/" + owner.name + "/internal/modules/" + m.name + "/" + m.name + ".spec.json";
      check(read(name).name === m.name, "Module identity differs in source.");
      specPaths.set(m.name, name);
      specHashes.set(m.name, hashes.get(name));
    }
    return d;
  });
  counts.modules = ownership.size;
  const base = members[0].name;
  const design = {
    ...inputs[0],
    name: base,
    modules: inputs.flatMap((d, i) => d.modules.map((m) => (i ? { ...m, service: members[i].name } : m))),
  };
  const a = projectModel.architectureFor(design);
  a.project.name = "PURA";
  for (const [i, service] of a.services.entries()) {
    service.domains = domains.filter(([, , group]) => group === i).map(([code]) => code);
    Object.assign(service, projectModel.position(i, 4));
  }
  applyDomainRegister(a, base, ownership);
  const requirement = (id, service, key, source, role) => ({
    id,
    service,
    module: "",
    operation: "",
    workflow: "",
    rule: "",
    test: "",
    owner: "",
    criteria: key + " · " + source + " · " + role,
  });
  a.requirements = [
    ...operations.map((o) =>
      requirement("catalogue-" + o.id, members[o.group].name, o.key, o.requirement, o.role),
    ),
    ...pilot.map(([id, source, method, p, role]) =>
      requirement("pilot-" + id, base, method + " " + p, source, role),
    ),
  ];
  design.architecture = a;
  const split = structuredClone(design);
  split.architecture.project.name = "PURA · Catalogue";
  split.architecture.project.id = crypto.randomUUID();
  split.name = domains[0][0].toLowerCase();
  // This is a distinct, isolated catalogue. Do not absorb the pilot service
  // into a business domain or turn an owner label into a network dependency.
  split.modules = split.modules.filter((m) => m.service);
  for (const m of split.modules) {
    m.service = ownership.get(m.name).toLowerCase();
    if (m.service === split.name) delete m.service;
  }
  const splitGraph = projectModel.architectureFor({ ...split, architecture: undefined });
  split.architecture.services = splitGraph.services;
  for (const [i, s] of splitGraph.services.entries()) {
    const [code, , group] = domains.find(([c]) => c.toLowerCase() === s.name);
    s.unit = members[group].name;
    s.domains = [code];
    Object.assign(s, projectModel.position(i, 7));
  }
  split.architecture.resources = split.architecture.resources.filter((m) => m.service !== base);
  for (const r of split.architecture.resources) r.service = ownership.get(r.name).toLowerCase();
  split.architecture.requirements = operations.map((o) =>
    requirement("catalogue-" + o.id, o.service.toLowerCase(), o.key, o.requirement, o.role),
  );
  for (const [d, n] of [
    [design, 11],
    [split, 37],
  ]) {
    const restored = readDesign(JSON.stringify(d));
    const expected = d.modules.map((m) =>
      m.lockedViews?.includes("endpoints")
        ? { ...m, behavior: { ...m.behavior, actions: [], bulk: false } }
        : m,
    );
    check(
      same(restored.modules, expected) && servicePlans(plan(restored)).length === n,
      "The model round trip lost a service or changed a module.",
    );
  }
  return {
    design,
    split,
    counts,
    specHashes,
    matches(name, actual) {
      const original = read(specPaths.get(name));
      // The Go compiler fills omitted terminal states with empty arrays only
      // when an explicit transition map is present (internal/scaffold/spec.go).
      if (original.transitions && Object.keys(original.transitions).length)
        for (const status of original.statuses) original.transitions[status] ??= [];
      return same(actual, original);
    },
    recheck() {
      for (const key of hashes.keys()) read(key);
      return hashes.size;
    },
  };
}
module.exports = { loadJSON, domainOf, applyDomainRegister, countEvidence, confirmScenarios, verifiedDesign, reference };
