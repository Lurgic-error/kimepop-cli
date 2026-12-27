module.exports = async function fixture(runtime = "node") {
  const { blank, moduleSpec, field } = await import("../gui/web/design.mjs");
  const m = moduleSpec("invoice");
  m.statuses = ["draft", "ready", "paid"];
  m.fields = [
    field("code", "string", true),
    field("quantity", "integer", true),
    { ...field("price", "decimal", true), arg: "12,2" },
    { ...field("total", "decimal"), arg: "14,2" },
  ];
  for (const [key, type, initial] of [
    ["reference", "uuid", "uuid"],
    ["issuedOn", "dateOnly", "today"],
    ["issuedAt", "timestamp", "now"],
  ])
    m.fields.push({ ...field(key, type, true), options: { dynamicDefault: initial } });
  m.fields.push(field("memo", "string"), field("checked", "boolean"), field("checkedAt", "date"));
  m.fields.push({ ...field("priority", "enum"), arg: "low,normal,high" });
  m.behavior = {
    ...(runtime === "go" ? { auditTrail: true } : {}),
    initialStatus: "draft",
    transitions: { draft: ["ready"], ready: ["paid"], paid: [] },
    indexes: [{ fields: { code: 1, quantity: -1 }, options: { unique: true } }],
    computed: { total: { op: "multiply", args: ["quantity", "price"], rounding: "exact", version: 1 } },
    customActions: {
      stageOptions: {
        builtin: "workflow",
        target: "query",
        from: [],
        to: [],
        method: "GET",
        path: "stages",
        permission: "invoice:stages",
      },
      nextStages: {
        builtin: "transitions",
        target: "query",
        from: [],
        to: [],
        method: "GET",
        path: "next-stages",
        permission: "invoice:transitions",
      },
      requestReview: {
        builtin: "publish",
        target: "collection",
        from: [],
        to: [],
        method: "POST",
        path: "request-review",
        permission: "invoice:requestReview",
        event: "REVIEW_REQUESTED",
      },
      finalize: {
        from: ["draft"],
        to: ["ready"],
        event: "FINALIZED",
        method: "PATCH",
        path: "finalize",
        permission: "invoice:finalize",
        input: { note: { type: "string", required: true } },
        set: { memo: "input.note", checked: true, checkedAt: "now" },
      },
      escalate: {
        from: [],
        to: [],
        event: "ESCALATED",
        method: "PATCH",
        path: "escalate",
        permission: "invoice:escalate",
        set: { priority: { literal: "high" } },
      },
      reprioritize: {
        from: [],
        to: [],
        event: "REPRIORITIZED",
        method: "POST",
        path: "reprioritize",
        permission: "invoice:prioritize",
        set: { priority: "input.level" },
        input: { level: { type: "enum", values: ["low", "normal", "high"], required: true } },
      },
      amend: {
        from: [],
        to: [],
        method: "POST",
        path: "amend",
        permission: "invoice:amend",
        event: "AMENDED",
        input: { units: { type: "integer", required: true } },
        set: { quantity: "input.units" },
      },
    },
    basePath: "bills",
    actions: ["list", "find", "create", "update", "changeStatus"],
    permissions: { update: "billing:edit" },
  };
  return { ...blank(), runtime, database: "sqlite", nodeDatabase: "sqlite", name: "ledger", modules: [m] };
};
