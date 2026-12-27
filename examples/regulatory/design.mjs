// All identities, contracts, amounts and rules in these examples are fictional.
import { field, moduleSpec, plan } from "../../gui/web/design.mjs";
import { architectureFor } from "../../gui/web/project-model.mjs";
import { pathToFileURL } from "node:url";
const id = (n) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const key = () => field("reference", "string", true);
const ref = (name, arg) => ({ ...field(name, "ref", true), arg });
const base = (name) => ({
  version: 1,
  name,
  runtime: "go",
  database: "postgres",
  nodeDatabase: "sqlite",
  enterprise: false,
  modules: [],
});
function add(d, service, name, fields, extra = {}) {
  d.modules.push({ ...moduleSpec(name), ...(service === d.name ? {} : { service }), fields, ...extra });
}
function finalize(d, title, domains, links) {
  const a = (d.architecture = architectureFor(d));
  a.project.id = id(1);
  a.project.name = title;
  a.services.forEach((s, i) => {
    s.id = id(10 + i);
    s.domains = domains[s.name];
  });
  a.resources.forEach((r, i) => (r.id = id(1000 + i)));
  a.integrations = links;
  plan(d);
  return d;
}
function link(source, target, sourceModule, targetModule, plural, trigger = "create") {
  return {
    id: "send-" + source + "-" + target,
    version: 1,
    enabled: true,
    source,
    target,
    sourceModule,
    targetModule,
    trigger,
    method: "POST",
    path: "/api/v1/" + plural,
    permission: targetModule + ":create",
    protocol: "event",
    tenant: "default",
    organization: "",
    topic: source + (trigger.startsWith("action:") ? "." + trigger.slice(7) : ".recorded"),
    timeoutMs: 3000,
    retries: trigger.startsWith("action:") ? 5 : 2,
    backoffMs: trigger.startsWith("action:") ? 1000 : 100,
    breakerThreshold: 5,
    cooldownMs: 30000,
    mappings: [{ from: "reference", to: "reference", type: "string", required: true, transform: "copy" }],
  };
}
export function scale() {
  const d = base("intake"),
    links = [],
    domains = {};
  const owners = [
    "intake",
    "licensing",
    "compliance",
    "verification",
    "monitoring",
    "inspection",
    "reporting",
    "planning",
    "appeals",
    "records",
    "delivery",
  ];
  for (const [i, owner] of owners.entries()) {
    domains[owner] = [];
    add(d, owner, "receipt", [key(), field("notes", "text")], { statuses: ["pending", "recorded"] });
    if (i) links.push(link(owners[i - 1], owner, "receipt", "receipt", "receipts"));
    for (let j = i + 1; j <= 37; j += owners.length) {
      const root = "survey" + j;
      domains[owner].push("Survey " + j);
      add(d, owner, root, [key(), field("year", "integer", true)], {
        behavior: { indexes: [{ fields: { reference: 1, year: 1 }, options: { unique: true } }] },
      });
      add(d, owner, "sample" + j, [key(), ref("surveyId", root)]);
      add(d, owner, "finding" + j, [key(), ref("sampleId", "sample" + j), field("notes", "text")]);
    }
  }
  for (const m of d.modules) m.behavior = { ...m.behavior, recordScope: "creator" };
  return finalize(d, "Fictional regulatory scale exercise", domains, links);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(process.argv[2] === "pilot" ? pilot() : scale(), null, 2));

export function pilot() {
  const d = base("casework");
  d.database = "sqlite";
  const commands = {
    submit: ["draft", "submitted"],
    correct: ["submitted", "correction"],
    resubmit: ["correction", "submitted"],
    complete: ["submitted", "complete"],
    hold: ["complete", "held"],
    resume: ["held", "complete"],
    decide: ["complete", "approved"],
    deny: ["complete", "denied"],
    issue: ["approved", "granted"],
    revoke: ["granted", "revoked"],
    withdraw: ["submitted", "withdrawn"],
  };
  const statuses = [...new Set(Object.values(commands).flat())];
  const transitions = Object.fromEntries(statuses.map((s) => [s, []])),
    customActions = {};
  for (const [name, [from, to]] of Object.entries(commands)) {
    transitions[from].push(to);
    customActions[name] = {
      from: [from],
      to: [to],
      method: "PATCH",
      path: name,
      event: "REQUEST_" + name.toUpperCase(),
      permission: "submission:" + name,
    };
  }
  const rules = [
    {
      id: "proof",
      condition: {
        any: [
          ["academic", "endorsement"],
          ["commercial", "signoff"],
        ].map(([value, field]) => ({
          all: [
            { field: "category", op: "eq", value },
            { field, op: "present" },
          ],
        })),
      },
    },
  ];
  const guards = [
    { from: "draft", to: "submitted", required: ["proposal"] },
    {
      from: "submitted",
      to: "complete",
      rule: "proof",
      withinMinutes: 7200,
      escalation: "casework:escalate",
    },
    { from: "complete", to: "held", permission: "workflow:hold", independent: true },
    { from: "held", to: "complete", permission: "workflow:release", independent: true, rule: "proof" },
    { from: "complete", to: "approved", independent: true, rule: "proof" },
    ...[
      ["complete", "denied"],
      ["approved", "granted"],
    ].map(([from, to]) => ({ from, to, independent: true })),
  ];
  const decimal = (name, arg, required = true) => ({ ...field(name, "decimal", required), arg });
  add(
    d,
    d.name,
    "submission",
    [
      { ...key(), options: { unique: true, updatable: false } },
      { ...field("category", "enum", true), arg: "academic,commercial" },
      field("evidence", "document"),
      field("proposal"),
      field("endorsement"),
      field("signoff"),
      decimal("amount", "18,2"),
      decimal("rate", "8,3"),
      decimal("charge", "18,2", false),
    ],
    {
      statuses,
      behavior: {
        release: {
          version: 1,
          field: "evidence",
          approval: "approved",
          granted: "granted",
          minutes: 1440,
          delegation: {
            version: 1,
            provider: "entitlements",
            module: "mandate",
            collection: "mandates",
            purpose: "release",
            timeoutMs: 1500,
          },
        },
        auditTrail: true,
        actions: ["find", "list", "create", "update"],
        transitions,
        customActions,
        schedule: { version: 1, first: "2026-01-01T00:00:00Z", minutes: 0, attempts: 2 },
        scenarios: [
          {
            id: "missing",
            rule: "proof",
            at: "2026-01-01T00:00:00Z",
            facts: { category: "academic" },
            expected: "deny",
          },
          {
            id: "endorsed",
            rule: "proof",
            at: "2026-01-01T00:00:00Z",
            facts: { category: "academic", endorsement: "fictional" },
            expected: "allow",
          },
        ],
        portal: {
          version: 1,
          title: "Data requests",
          timeline: true,
          commands: Object.keys(commands),
          columns: ["reference", "category", "proposal", "endorsement", "signoff", "amount", "rate"],
        },
        computed: { charge: { op: "multiply", args: ["amount", "rate"], rounding: "halfUp", version: 1 } },
        workflowPolicy: { version: 1, rules, guards },
      },
    },
  );
  const domains = {
    casework: ["Requests"],
    entitlements: ["Access"],
    releases: ["Documents"],
    alerts: ["Notifications"],
  };
  const links = [];
  for (const name of Object.keys(domains).slice(1)) {
    add(d, name, "receipt", [key()], {
      behavior: {
        storage: "relational",
        actions: ["find", "list", "create"],
        portal: { version: 1, title: domains[name][0] + " intake", columns: ["reference"] },
      },
    });
    links.push(
      link(
        d.name,
        name,
        "submission",
        "receipt",
        "receipts",
        name === "entitlements" ? "create" : "action:issue",
      ),
    );
  }
  add(
    d,
    "entitlements",
    "mandate",
    ["delegate", "resource", "operation", "purpose", "tenant", "validFrom", "validUntil"].map((k) =>
      field(k, "string", true),
    ),
    {
      statuses: ["active", "revoked"],
      behavior: {
        actions: ["create", "find", "list"],
        bulk: false,
        transitions: { active: ["revoked"], revoked: [] },
        customActions: {
          revoke: {
            from: ["active"],
            to: ["revoked"],
            method: "PATCH",
            path: "revoke",
            event: "MANDATE_REVOKED",
            permission: "mandate:revoke",
          },
        },
      },
    },
  );
  return finalize(d, "Fictional data request pilot", domains, links);
}
