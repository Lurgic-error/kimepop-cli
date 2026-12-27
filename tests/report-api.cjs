const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");

function section(report, title) {
  const s = report.sections.find((s) => s.title === title);
  assert.ok(s, "Missing " + title);
  return s.body.map((row) => Object.fromEntries(s.head.map((name, i) => [name, row[i]])));
}

async function sample() {
  const api = await import("../gui/web/project-report.mjs");
  const { architectureFor, ownersOf } = await import("../gui/web/project-model.mjs");
  const field = (name, flags = {}) => ({ name, type: "string", required: false, array: false, ...flags });
  const model = {
    name: "store",
    runtime: "go",
    database: "sqlite",
    nodeDatabase: "sqlite",
    serviceProfiles: [{ name: "ledger", runtime: "node", database: "sqlite" }],
    modules: [
      {
        name: "order",
        fields: [field("label")],
        statuses: [],
        behavior: {
          actions: ["list", "find"],
          basePath: "shipments",
          permissions: { read: "dispatch:read" },
        },
      },
      { name: "order/line", fields: [field("code")], statuses: [], behavior: { actions: ["find"] } },
      {
        name: "order",
        service: "ledger",
        fields: [field("amount"), field("protectedNote", { internal: true })],
        statuses: [],
        behavior: {
          actions: ["list", "find"],
          customActions: {
            post: {
              method: "PATCH",
              path: "post",
              target: "record",
              permission: "ledger:post",
              input: { memo: { type: "string", required: true } },
            },
          },
        },
      },
    ],
  };
  const a = architectureFor(model);
  const requirement = {
    id: "SHIP-1",
    service: "store",
    module: "order",
    workflow: "",
    rule: "",
    operation: "list",
    test: "",
    owner: "Dispatch",
    criteria: "List only permitted shipments.",
  };
  a.requirements = [requirement];
  const ctx = { a, services: ownersOf(model), modules: model.modules };
  const projection = (name, runtime, prefix, revision, modules, routes) => ({
    reportSource: { name, runtime, prefix },
    revision,
    modules,
    routes,
    dev: false,
    host: "https://example.invalid",
    archiveScope: "hidden-origin",
    account: { ref: "hidden-principal" },
  });
  const route = (module, method, path, permission, flags = {}) => ({
    module,
    id: method + " " + path,
    method,
    path,
    permission,
    description: "hidden-description",
    ...flags,
  });
  const services = {
    store: projection(
      "store",
      "go",
      "/dispatch/v3",
      "a".repeat(64),
      [
        { name: "order", base: "/dispatch/v3/shipments", idField: "orderId" },
        { name: "order/line", base: "/dispatch/v3/shipments/lines", idField: "lineId" },
      ],
      [
        route("order", "GET", "/dispatch/v3/shipments", "dispatch:read"),
        route("order", "POST", "/dispatch/v3/shipments/{orderId}/files", "order:uploadFile"),
        route("order/line", "GET", "/dispatch/v3/shipments/lines/{lineId}", "line:read"),
      ],
    ),
    ledger: projection(
      "ledger",
      "node",
      "/ledger/v7",
      "b".repeat(64),
      [
        {
          name: "order",
          base: "/ledger/v7/orders",
          idField: "orderId",
          writeOnly: [{ name: "classifiedNote" }],
        },
      ],
      [
        route("order", "GET", "/ledger/v7/orders/{orderId}", "ledger:read"),
        route("order", "GET", "/ledger/v7/orders/{orderId}/files/{attachmentKey}", "console:downloadFile", {
          synthetic: true,
        }),
        route("order", "PATCH", "/ledger/v7/orders/{orderId}/post", "ledger:post", {
          contract: {
            body: [
              { name: "memo", type: "string", required: true, values: ["hidden-choice"] },
              { name: "apiKey", type: "string" },
              { name: "classifiedNote", type: "string" },
              { name: "protectedNote", type: "string" },
            ],
          },
        }),
        route("order", "GET", "/ledger/v7/orders/search", "ledger:search", {
          contract: {
            query: [{ name: "region", type: "enum", required: true, values: ["hidden-region"] }],
            read: "ledger:read",
          },
        }),
      ],
    ),
  };
  return { ctx, api, services, requirement };
}

for (const runtime of ["go", "node"]) {
  test(runtime + " API report keeps the resource's operation ID across supported draft renames", async () => {
    const { api, requirement } = await sample();
    const { architectureFor, ownersOf } = await import("../gui/web/project-model.mjs");
    const { checkPlacement } = await import("../gui/web/design.mjs");
    const current = {
      name: "order",
      domain: "",
      fields: [{ name: "title", type: "string", required: true, array: false, arg: "" }],
      statuses: [],
      behavior: { actions: ["list", "find"], permissions: { read: "dispatch:read" } },
    };
    const d = {
      name: "dispatch",
      runtime,
      enterprise: false,
      database: "sqlite",
      nodeDatabase: "sqlite",
      modules: [current],
    };
    d.architecture = architectureFor(d);
    d.architecture.requirements = [{ ...requirement, service: d.name, module: "", operation: "" }];
    const capture = () =>
      section(
        api.projectReport({
          a: d.architecture,
          services: ownersOf(d),
          modules: d.modules,
        }),
        "API reference",
      );
    const before = capture();
    const next = { ...current, name: "shipment" };
    const identity = d.architecture.resources[0].id;
    d.architecture = checkPlacement(d, current, next);
    d.modules = [next];
    const after = capture();
    assert.equal(d.architecture.resources[0].id, identity);
    assert.ok(before.some((r) => r.Path === "/api/v1/orders/{orderId}"));
    assert.ok(after.some((r) => r.Path === "/api/v1/shipments/{shipmentId}"));
    assert.ok(after.every((r) => !r.Path.includes("orders") && r.Permission === "dispatch:read"));
    assert.deepEqual(
      after.map((r) => r["Operation ID"]),
      [identity + "/GET", identity + "/GET/{}", identity + "/GET/lookup"],
    );
    assert.deepEqual(
      after.map((r) => r["Operation ID"]),
      before.map((r) => r["Operation ID"]),
    );
    next.behavior = { ...next.behavior, basePath: "deliveries" };
    const remounted = capture();
    assert.deepEqual(
      remounted.map((r) => r["Operation ID"]),
      before.map((r) => r["Operation ID"]),
    );
    assert.ok(
      remounted.every((r) => r.Path.startsWith("/api/v1/deliveries") && r.Permission === "dispatch:read"),
    );
  });
}

test("API report IDs match the workspace directory under custom prefixes and ignore untrusted keys", async () => {
  const { ctx, api, services } = await sample();
  const { operationDirectory } = require("../gui/architecture");
  const expected = new Map();
  for (const [owner, service] of Object.entries(services)) {
    const projected = service.routes.map((r) => ({
      ...r,
      path: "/api/v1" + r.path.slice(service.reportSource.prefix.length),
    }));
    for (const r of operationDirectory(ctx.a.resources, owner, projected))
      expected.set(owner + " " + r.id, r.operationKey);
  }
  services.store.routes[0].operationKey = "hidden-untrusted-key";
  ctx.apiReference = async (name) => services[name];
  const report = await api.prepareReport(ctx);
  const rows = section(report, "API reference");
  assert.equal(expected.size, rows.length);
  assert.equal(new Set(rows.map((r) => r["Operation ID"])).size, rows.length);
  for (const r of rows) {
    const key = expected.get(r.Service + " " + r.Method + " " + r.Path);
    assert.ok(key);
    assert.equal(r["Operation ID"], key);
    for (const format of ["json", "md", "html"]) {
      const text = api.serializeReport(report, format);
      assert.ok(text.includes(key));
      assert.doesNotMatch(text, /hidden-untrusted-key/);
    }
  }
});

test("an ambiguous parameter-only route alias cannot issue the same operation ID twice", async () => {
  const { ctx, api, services } = await sample();
  const original = services.ledger.routes.find((r) => r.synthetic);
  const path = original.path.replace("{attachmentKey}", "{documentId}");
  services.ledger.routes.push({ ...original, path, id: original.method + " " + path });
  ctx.apiReference = async (name) => services[name];
  await assert.rejects(api.prepareReport(ctx), /API reference/);
});

test("a changed route, method or resource gets a distinct report identity without carrying old permissions", async () => {
  const { ctx, api } = await sample();
  const ledger = ctx.modules.find((m) => m.service === "ledger");
  const resource = ctx.a.resources.find((m) => m.service === "ledger");
  const action = ledger.behavior.customActions.post;
  const capture = () => {
    const routes = section(api.projectReport(ctx), "API reference");
    const row = routes.find((r) => r.Permission === action.permission);
    assert.ok(row);
    assert.equal(row.Path, "/api/v1/orders/{orderId}/" + action.path);
    assert.equal(row.Method, action.method);
    return row["Operation ID"];
  };
  const before = capture();
  action.permission = "ledger:approve";
  assert.equal(capture(), before);
  action.method = "POST";
  const changedMethod = capture();
  action.path = "approve";
  const changedPath = capture();
  resource.id = randomUUID();
  assert.equal(new Set([before, changedMethod, changedPath, capture()]).size, 4);
});

test("report operation IDs stay bound to the resource snapshot throughout asynchronous source reads", async () => {
  const { ctx, api, services } = await sample();
  const initial = ctx.a.resources.map(({ id }) => id);
  ctx.apiReference = async (name) => {
    for (const resource of ctx.a.resources) resource.id = randomUUID();
    return services[name];
  };
  const rows = section(await api.prepareReport(ctx), "API reference");
  assert.ok(rows.every((row) => initial.includes(row["Operation ID"].split("/")[0])));
  assert.ok(initial.every((id) => rows.some((row) => row["Operation ID"].startsWith(id + "/"))));
});

test("an IAM-only reference has no empty operation ID column and rows stay aligned when a later service has IDs", async () => {
  const { ctx, api, services } = await sample();
  ctx.services[0].identity = true;
  services.store.modules.push(...["users", "roles", "sessions"].map((name) => ({ name })));
  services.store.routes = [
    {
      module: "users",
      method: "GET",
      path: "/dispatch/v3/users",
      id: "GET /dispatch/v3/users",
      permission: "users:read",
    },
  ];
  const ledger = services.ledger.routes;
  services.ledger.routes = [];
  ctx.apiReference = async (name) => services[name];
  const first = section(await api.prepareReport(ctx), "API reference");
  assert.equal(first.length, 1);
  assert.equal(Object.hasOwn(first[0], "Operation ID"), false);
  services.ledger.routes = ledger;
  const rows = section(await api.prepareReport(ctx), "API reference");
  assert.equal(rows[0]["Operation ID"], "");
  assert.equal(rows[0].Permission, "users:read");
  assert.ok(rows.slice(1).every((row) => row["Operation ID"]));
});

test("draft API reference projects scoped route templates without implying a saved or live service", async () => {
  const { ctx, api } = await sample();
  const report = api.projectReport(ctx),
    routes = section(report, "API reference");
  assert.equal(report.counts.endpoints, routes.length);
  assert.deepEqual(
    section(report, "API coverage").map((r) => r.Source),
    ["Design projection", "Design projection"],
  );
  assert.ok(
    routes.some(
      (r) =>
        r.Service === "store" &&
        r.Method === "GET" &&
        r.Path === "/api/v1/shipments/{orderId}" &&
        r.Permission === "dispatch:read",
    ),
  );
  assert.ok(routes.some((r) => r.Module === "order/line" && r.Path === "/api/v1/shipments/lines/{lineId}"));
  assert.ok(
    routes.some(
      (r) => r.Service === "ledger" && r.Path === "/api/v1/orders/{orderId}/post" && r.Method === "PATCH",
    ),
  );
  assert.ok(
    !routes.some((r) => r.Method === "DELETE" || r.Path.includes("bulk") || r.Path.includes("files")),
  );
  assert.doesNotMatch(JSON.stringify(routes), /protectedNote|hidden-/);
  assert.match(api.serializeReport(report, "md"), /Design projection/);
  assert.equal(report.basis, "Design only");
});

test("a legacy endpoint lock prevents projecting default actions or grants for a closed module", async () => {
  const {ctx, api} = await sample();
  const closed = ctx.modules.find(m => m.name === "order/line");
  closed.lockedViews = ["endpoints"];
  delete closed.behavior;
  const report = api.projectReport(ctx);
  assert.ok(!section(report, "API reference").some(r => r.Module === closed.name));
  assert.ok(!section(report, "Operation permissions").some(r => r["Service / module"] === "store / order/line"));
});

test("generated API reference lists each source-owned verb, mount, parameter and grant without draft extras", async () => {
  const { ctx, api, services } = await sample(),
    reads = [];
  ctx.apiReference = async (name) => {
    reads.push(name);
    if (name === "ledger") services.store.routes[0].path = "/late-path";
    return services[name];
  };
  const report = await api.prepareReport(ctx);
  assert.deepEqual(reads, ["store", "ledger"]);
  const routes = section(report, "API reference");
  assert.equal(routes.length, 7);
  assert.equal(report.counts.endpoints, 7);
  assert.deepEqual(
    section(report, "API coverage").map((r) => [r.Service, r.Prefix, r.Routes, r["Source revision"]]),
    [
      ["store", "/dispatch/v3", 3, "a".repeat(64)],
      ["ledger", "/ledger/v7", 4, "b".repeat(64)],
    ],
  );
  assert.ok(routes.every((r) => !r.Path.startsWith("/api/v1") && r.Authentication));
  const find = (path) => routes.find((r) => r.Path === path);
  assert.match(find("/dispatch/v3/shipments").Query, /limit/);
  assert.match(find("/dispatch/v3/shipments/{orderId}/files").Body, /multipart.*file/i);
  assert.match(find("/ledger/v7/orders/{orderId}/post").Body, /memo.*string.*required/i);
  assert.match(find("/ledger/v7/orders/search").Query, /region.*enum.*required/i);
  assert.match(find("/ledger/v7/orders/search").Permission, /ledger:search.*ledger:read/);
  const download = find("/ledger/v7/orders/{orderId}/files/{attachmentKey}");
  assert.match(download["Path parameters"], /orderId.*attachmentKey/);
  assert.match(download.Permission, /ledger:read/);
  assert.match(download.Permission, /console:listFiles/);
  assert.match(download.Source, /Managed/);
  assert.doesNotMatch(JSON.stringify(routes), /apiKey|classifiedNote|protectedNote/);
  for (const type of ["html", "md", "json"]) {
    const value = api.serializeReport(report, type);
    assert.match(value, /API reference/);
    assert.match(value, /dispatch\/v3\/shipments/);
    assert.doesNotMatch(
      value,
      /hidden-|example\.invalid|late-path|apiKey|classifiedNote|archiveScope|Bearer /,
    );
  }
  assert.doesNotMatch(api.serializeReport(report, "csv"), /ledger\/v7|dispatch\/v3|API reference/);
  assert.throws(
    () => api.serializeReport({ ...report, counts: { ...report.counts, endpoints: 0 } }, "json"),
    /totals/,
  );
});

test("source references refuse changed ownership, invalid paths, duplicates, missing grants and private errors", async () => {
  for (const edit of [
    (s) => (s.reportSource.name = "ledger"),
    (s) => (s.reportSource.runtime = "node"),
    (s) => (s.reportSource.prefix = "/wrong"),
    (s) => (s.modules[0].base = "/dispatch/v3/another"),
    (s) => (s.routes[2].module = "order"),
    (s) => s.modules.pop(),
    (s) => s.modules.push(s.modules[0]),
    (s) => s.routes.push(s.routes[0]),
    (s) => (s.routes[0].module = "other"),
    (s) => (s.routes[0].id = "stale"),
    (s) => (s.routes[0].permission = ""),
    (s) => (s.routes[0].permission = "hidden-value"),
    (s) => (s.revision = "hidden-revision"),
    (s) => (s.routes[0].path += "/?token=hidden-value"),
    (s) => (s.routes[0].path += "/../files"),
    (s) => (s.routes[0].path += "/{id}/{id}"),
    (s) => (s.routes[0].path += "/" + "x".repeat(8192)),
    () => {
      throw Error("hidden-provider-error");
    },
  ]) {
    const { ctx, api, services } = await sample();
    ctx.apiReference = async (name) => {
      if (name === "store") {
        edit(services.store);
        const first = services.store.routes[0];
        if (first.id !== "stale") first.id = first.method + " " + first.path;
      }
      return services[name];
    };
    await assert.rejects(
      api.prepareReport(ctx),
      (e) => /reference|route|source/i.test(e.message) && !/hidden-|token=/.test(e.message),
      String(edit),
    );
  }
});

test("source API route and linked observation must agree on endpoint, module and source revision", async () => {
  for (const change of ["route", "module", "revision", "none"]) {
    const { ctx, api, services, requirement } = await sample();
    requirement.operation = "GET /dispatch/v3/shipments";
    requirement.test = randomUUID();
    const revision = services.store.revision;
    ctx.evidence = async () => ({
      revision,
      tests: [
        {
          id: requirement.test,
          route: requirement.operation,
          module: "order",
          stale: false,
          result: {
            runId: randomUUID(),
            source: revision,
            at: new Date().toISOString(),
            status: 200,
            passed: true,
          },
        },
      ],
    });
    if (change === "route") services.store.routes.shift();
    if (change === "module") services.store.routes[0].module = "order/line";
    if (change === "revision") services.store.revision = "c".repeat(64);
    ctx.apiReference = async (name) => services[name];
    if (change === "none") assert.equal((await api.prepareReport(ctx)).counts.observations, 1);
    else await assert.rejects(api.prepareReport(ctx), /reference|route|source|endpoint/i);
  }
});

test("a cancelled API catalogue read stops before the next service or download", async () => {
  const { ctx, api, services } = await sample();
  const controller = new AbortController(),
    seen = [];
  ctx.signal = controller.signal;
  ctx.apiReference = async (name) => {
    seen.push(name);
    controller.abort();
    return services[name];
  };
  await assert.rejects(api.prepareReport(ctx), /closed|cancel/i);
  assert.deepEqual(seen, ["store"]);
});

test("a workspace-wide revision change invalidates even individually current catalogues", async () => {
  const { ctx, api, services } = await sample();
  ctx.apiReference = async (name) => services[name];
  ctx.confirmReference = async () => {
    throw Error("private-revision-error");
  };
  await assert.rejects(
    api.prepareReport(ctx),
    (e) => /reference/i.test(e.message) && !/private-revision/.test(e.message),
  );
});

test("request documentation intersects public fields, excludes private values and distinguishes version and lifecycle inputs", async () => {
  const { ctx, api, services } = await sample();
  const m = ctx.modules.find((m) => m.service === "ledger");
  m.fields.push(
    { name: "memo", type: "string", required: true, array: true },
    { name: "currency", type: "string", required: true, options: { default: "hidden-default" } },
    { name: "privateNotes", type: "string", options: { sensitive: true } },
    { name: "signingValue", type: "encrypted" },
    { name: "regulatedValue", type: "string", readPermission: "ledger:private" },
    { name: "maskedValue", type: "string", mask: "hash" },
    { name: "sourceOnly", type: "string" },
  );
  const { architectureFor } = await import("../gui/web/project-model.mjs");
  ctx.a = architectureFor({ name: "store", modules: ctx.modules, architecture: ctx.a }, ctx.services);
  const service = services.ledger;
  service.modules[0].fields = m.fields.filter((f) => f.name !== "sourceOnly");
  service.routes.push(
    ...[
      ["POST", "", "create"],
      ["PATCH", "/{orderId}", "update"],
      ["PATCH", "/{orderId}/archive", "archive"],
      ["PATCH", "/{orderId}/restore", "restore"],
      ["DELETE", "/{orderId}", "delete"],
    ].map(([method, suffix, action]) => {
      const path = "/ledger/v7/orders" + suffix;
      return { module: "order", id: method + " " + path, method, path, permission: "ledger:" + action };
    }),
  );
  ctx.apiReference = async (name) => services[name];
  const report = await api.prepareReport(ctx),
    routes = section(report, "API reference");
  const body = (op) => routes.find((r) => r.Permission === "ledger:" + op).Body;
  assert.match(body("create"), /memo \(string\[\], required\)/);
  assert.match(body("create"), /currency \(string\)/);
  assert.doesNotMatch(body("update"), /required/);
  assert.match(body("archive"), /reason.*required/);
  assert.match(body("delete"), /reason.*required/);
  assert.equal(body("restore"), "");
  assert.doesNotMatch(
    JSON.stringify(routes),
    /apiKey|sourceOnly|regulatedValue|protectedNote|signingValue|privateNotes|maskedValue|hidden-default/,
  );
});
