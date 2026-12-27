const test = require("node:test");
const assert = require("node:assert/strict");
const example = require("./fixtures/service-links.json");
const route = "/billing/v1/invoices";

async function environment(runtime = "go") {
  const model = await import("../gui/web/project-model.mjs");
  const lib = await import("../gui/web/project-links.mjs");
  const api = await import("../gui/web/openapi-import.mjs");
  const field = (name, type = "string", required = false) => ({
    name,
    type,
    required,
    array: false,
    arg: "",
  });
  const design = {
    name: "orders",
    runtime,
    database: "sqlite",
    nodeDatabase: "sqlite",
    modules: [
      {
        name: "order",
        fields: [field("code"), field("quantity", "integer"), field("note")],
        domain: "",
        statuses: [],
      },
      {
        name: "invoice",
        service: "invoicing",
        fields: [
          field("reference", "string", true),
          field("quantity", "integer"),
          field("note"),
          { ...field("staffOnly"), options: { sensitive: true } },
        ],
        domain: "",
        statuses: [],
      },
    ],
  };
  const ctx = { a: model.architectureFor(design), services: model.ownersOf(design), modules: design.modules };
  const link = lib.connection(ctx, "orders", "invoicing");
  const read = (d, l = link) =>
    api.reviewOpenAPI(Buffer.from(typeof d === "string" ? d : JSON.stringify(d)), ctx, l);
  return { ctx, lib, link, api, read };
}
function document() {
  const fields = {
    type: "object",
    properties: { reference: { type: "string" }, quantity: { type: "integer" } },
    required: ["reference", "quantity"],
  };
  return {
    openapi: "3.1.0",
    info: { title: "Received invoices", version: "2.0" },
    security: [{ account: [] }],
    components: {
      schemas: { Invoice: fields },
      securitySchemes: { account: { scheme: "bearer", type: "http" } },
      requestBodies: {
        Create: { content: { "application/json": { schema: { $ref: "#/components/schemas/Invoice" } } } },
      },
    },
    paths: {
      [route]: {
        post: {
          requestBody: { $ref: "#/components/requestBodies/Create" },
          responses: { 201: { description: "Created" } },
        },
      },
    },
  };
}
for (const runtime of ["go", "node"])
  test(
    runtime +
      " OpenAPI import proposes a disabled scoped request and carries required fields through real export",
    async () => {
      const { ctx, lib, link, api, read } = await environment(runtime);
      const original = structuredClone(link);
      const doc = document();
      doc.servers = [{ url: "https://excluded.invalid" }];
      doc.components.schemas.Invoice["x-enabled"] = true;
      doc.components.schemas.Invoice["x-version"] = 7;
      doc.components.schemas.Invoice.properties.reference.example = "temporary example";
      const [request] = read(doc);
      assert.deepEqual(link, original);
      assert.equal(request.path, route);
      assert.equal(request.version, 7);
      assert.deepEqual(
        request.fields.map((f) => [f.name, f.type, f.required]),
        [
          ["reference", "string", true],
          ["quantity", "integer", true],
        ],
      );
      assert.doesNotMatch(
        JSON.stringify(request),
        /temporary example|excluded.invalid|x-enabled|securitySchemes/,
      );
      const proposal = api.proposeRequest(ctx, { ...link, enabled: true }, request);
      assert.equal(proposal.enabled, false);
      assert.equal(proposal.version, 7);
      assert.equal(proposal.permission, "invoice:create");
      assert.deepEqual(proposal.mappings, [
        { to: "quantity", from: "quantity", type: "integer", required: true, transform: "copy" },
      ]);
      assert.throws(() => api.checkRequestMappings(request, proposal), /reference/);
      proposal.mappings.push({
        to: "reference",
        from: "code",
        type: "string",
        required: true,
        transform: "copy",
      });
      api.checkRequestMappings(request, proposal);
      proposal.mappings[0].required = false;
      assert.throws(() => api.checkRequestMappings(request, proposal), /quantity/);
      proposal.mappings[0].required = true;
      proposal.mappings.push({
        to: "note",
        from: "note",
        type: "string",
        required: false,
        transform: "copy",
      });
      assert.throws(() => api.checkRequestMappings(request, proposal), /outside|included/i);
      proposal.mappings.pop();
      const result = lib.checkedProject(ctx, proposal);
      const files = require("../gui/integrations").integrationFiles(
        ctx.services,
        result.integrations,
        "invoicing",
      );
      const output = files["integrations/openapi.json"];
      const allowed = { ...ctx, a: result };
      assert.equal(lib.exportIntegration(allowed, "invoicing", "orders", "openapi"), output.toString());
      assert.throws(() => lib.exportIntegration(allowed, "orders", "unmatched", "openapi"), /matching/i);
      assert.throws(() => lib.exportIntegration(allowed, "orders", "", "asyncapi"), /event/i);
      assert.throws(() => lib.exportIntegration(allowed, "unknown", "", "openapi"), /service/i);
      assert.throws(() => lib.exportIntegration(allowed, "orders", "", "private"), /format/i);
      assert.throws(
        () => lib.exportIntegration({ ...allowed, readOnly: true }, "orders", "", "openapi"),
        /workspace/i,
      );
      const event = {
        ...proposal,
        id: "event-installment",
        protocol: "event",
        topic: "new-order",
        path: "/service/v2/invoices",
      };
      const two = { ...ctx, a: lib.checkedProject(allowed, event) };
      const filtered = JSON.parse(lib.exportIntegration(two, "orders", "new-order", "openapi"));
      assert.deepEqual(Object.keys(filtered.paths), [event.path]);
      const channel = JSON.parse(lib.exportIntegration(two, "invoicing", "new-order", "asyncapi"));
      assert.ok(channel.channels[event.topic].subscribe);
      assert.equal(channel.channels[event.topic].publish, undefined);
      const changed = structuredClone(two);
      changed.modules[1].fields[0].options = { sensitive: true };
      assert.throws(() => lib.exportIntegration(changed, "invoicing", "", "openapi"));
      assert.doesNotMatch(output.toString(), /temporary example|excluded.invalid/);
      const again = read(output.toString());
      assert.equal(again.length, 1);
      assert.equal(again[0].version, 7);
      assert.deepEqual(again[0].fields.map((f) => f.name).sort(), ["quantity", "reference"]);
      assert.equal(
        JSON.parse(output).paths[route].post.requestBody.content["application/json"].schema.anyOf[0][
          "x-enabled"
        ],
        false,
      );
      assert.deepEqual(link, original);
    },
  );
test("one file can declare multiple versions and unrelated paths without implying a default binding", async () => {
  const { read } = await environment();
  const doc = document();
  const item = doc.components.schemas.Invoice;
  doc.components.schemas.Invoice = {
    anyOf: [1, 3].map((v) => ({
      ...item,
      "x-version": v,
      title: "orders-v" + v,
      "x-target": "invoicing",
      "x-required-permission": "invoice:create",
    })),
  };
  doc.paths["/unrelated"] = { get: { responses: { 200: { description: "OK" } } } };
  assert.deepEqual(
    read(doc).map((r) => r.version),
    [1, 3],
  );
  const { integrationFiles } = require("../gui/integrations");
  const files = integrationFiles(example.services, example.integrations, "invoicing");
  const requests = read(files["integrations/openapi.json"].toString());
  assert.ok(requests.length >= 1);
  assert.equal(requests[0].path, "/api/v1/invoices");
});
test("OpenAPI import stops malformed, duplicate, untrusted and incompatible inputs before a draft change", async () => {
  const { ctx, link, read, api } = await environment();
  const original = structuredClone(link);
  for (const [edit, why] of [
    [(d) => (d.openapi = "2.0"), /OpenAPI 3/],
    [(d) => (d.security = []), /bearer/i],
    [(d) => (d.paths[route].post.security = [{}, ...d.security]), /bearer/i],
    [(d) => (d.paths[route].post.parameters = [{ name: "tier", in: "query", required: true }]), /parameter/i],
    [(d) => (d.components.securitySchemes.account.scheme = "basic"), /bearer/i],
    [(d) => (d.paths[route].post.responses = { 403: { description: "Forbidden" } }), /success/i],
    [(d) => (d.components.schemas.Invoice["x-target"] = "other"), /target/i],
    [(d) => (d.components.schemas.Invoice["x-required-permission"] = "other:create"), /permission/i],
    [(d) => (d.components.schemas.Invoice["x-version"] = 0), /version/i],
    [(d) => (d.components.schemas.Invoice.properties.reference.type = "number"), /type/i],
    [(d) => (d.components.schemas.Invoice.properties.reference.readOnly = true), /writ|public/i],
    [(d) => (d.components.schemas.Invoice.properties.staffOnly = { type: "string" }), /public/i],
    [(d) => d.components.schemas.Invoice.required.push("absent"), /required/i],
    [(d) => d.components.schemas.Invoice.required.push("quantity"), /required/i],
    [
      (d) => {
        delete d.components.schemas.Invoice.properties.reference;
        d.components.schemas.Invoice.required = [];
      },
      /reference/i,
    ],
    [(d) => (d.components.schemas.Invoice = { $ref: "https://excluded.invalid/fixture" }), /local/i],
    [(d) => (d.components.schemas.Invoice = { $ref: "#/components/schemas/Invoice" }), /circular/i],
    [
      (d) => {
        d.paths["/billing/v1/credits"] = d.paths[route];
        delete d.paths[route];
      },
      /no .*POST/i,
    ],
  ]) {
    const doc = document();
    edit(doc);
    assert.throws(() => read(doc), why);
    assert.deepEqual(link, original);
  }
  assert.throws(() => read('{"paths":{},"\\u0070aths":{}}'), /duplicate/i);
  assert.throws(() => read("{unfinished"), /JSON/);
  assert.throws(() => read("[".repeat(100) + "0" + "]".repeat(100)), /depth|nested/i);
  assert.throws(() => api.reviewOpenAPI(new Uint8Array(api.openAPILimit + 1), ctx, link), /MiB/);
  assert.throws(() => api.reviewOpenAPI(new Uint8Array([255]), ctx, link), /UTF-8|JSON/);
  const [request] = read(document());
  ctx.modules[1].fields[0].options = { sensitive: true };
  assert.throws(() => api.proposeRequest(ctx, link, request), /public|changed/);
});
test("a reviewed request cannot outlive new required fields on the target", async () => {
  const { ctx, link, read, api } = await environment();
  const [request] = read(document());
  ctx.modules[1].fields[2].required = true;
  assert.throws(() => api.proposeRequest(ctx, link, request), /required|changed/);
});
test("an import bounds repeated components and rejects incompatible request semantics", async () => {
  const { read } = await environment();
  for (const [edit, why] of [
    [
      (d) =>
        (d.paths[route].post.parameters = [{ name: "X-Kimepop-Organization", in: "header", required: true }]),
      /parameter/i,
    ],
    [(d) => (d.components.schemas.Invoice.properties.reference.oneOf = []), /type/i],
    [(d) => (d.components.schemas.Invoice.properties.reference.not = { type: "string" }), /type/i],
    [(d) => (d.components.schemas.Invoice.oneOf = [{ type: "string" }]), /object|alternative/i],
    [(d) => (d.components.schemas.Invoice.not = { type: "object" }), /object/i],
    [
      (d) =>
        (d.components.schemas.Invoice = { oneOf: Array(513).fill({ $ref: "#/components/schemas/Missing" }) }),
      /smaller|fewer/i,
    ],
    [
      (d) =>
        (d.components.schemas.Invoice.properties = Object.fromEntries(
          Array.from({ length: 500 }, (_, i) => ["column" + i, { type: "string" }]),
        )),
      /public/i,
    ],
    [
      (d) =>
        (d.info.other = "["
          .repeat(52)
          .split("")
          .reduce((v) => [v], 0)),
      /deeply/i,
    ],
  ]) {
    const value = document();
    edit(value);
    assert.throws(() => read(value), why);
  }
});
