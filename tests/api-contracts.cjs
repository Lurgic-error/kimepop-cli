const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { catalogue } = require("../gui/admin");

for (const runtime of ["go", "node"]) {
  test(runtime + " nested records require one exact generated mount and an unambiguous parent", (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-nested-routes-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const parent = { name: "order", fields: [] };
    const nested = {
      name: "order/line",
      fields: [],
      behavior: { basePath: "bulk-lines" },
      recordParent: { module: "order", field: "order" },
    };
    const read = (rows, modules = [nested, parent]) => {
      const doc = (name, id, methods) => {
        const header =
          runtime === "go"
            ? "\n## " + name + "\nID field `" + id + "`."
            : "Every record additionally carries the framework's base fields\n`" + id + "`, `isArchived`,";
        const lines = methods.map((value) => {
          const [method, suffix] = value.split(" ");
          return "| " + method + " | `/api/v1/" + suffix + "` | line:operate | Operation |";
        });
        return [header, ...lines, ""].join("\n");
      };
      const save = (file, value) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, value);
      };
      const parentDoc = doc("order", "orderId", ["GET orders", "GET orders/lookup"]);
      const childDoc = doc("order/line", "lineId", rows);
      if (runtime === "go") save(path.join(root, "docs/API.md"), parentDoc + childDoc);
      else {
        save(path.join(root, "src/modules/order/docs/API.md"), parentDoc);
        save(path.join(root, "src/modules/order/line/docs/API.md"), childDoc);
      }
      return catalogue(root, { runtime, modules }, "/bulk/api");
    };
    const mount = "orders/bulk-lines";
    const rootOrder = read([], [{ ...parent, recordParent: { module: ".", field: "root" } }]).modules[0];
    assert.equal(rootOrder.base, "/bulk/api/orders");
    assert.equal(rootOrder.idField, "orderId");
    assert.equal(rootOrder.recordParent, undefined, "A top-level collection cannot have a directory parent.");
    for (const methods of [["GET"], ["POST"], ["GET", "POST"]]) {
      const result = read([
        "GET " + mount + "/lookup",
        "POST " + mount + "/bulk",
        "PATCH " + mount + "/bulk/archive",
        "PATCH " + mount + "/bulk/restore",
        "PATCH " + mount + "/bulk",
        "DELETE " + mount + "/bulk",
        "POST " + mount + "/bulk-review",
        "POST " + mount + "/{lineId}/bulk",
        ...methods.map((m) => m + " " + mount),
      ]);
      const child = result.modules[0];
      assert.equal(child.base, "/bulk/api/" + mount);
      assert.equal(child.idField, "lineId");
      assert.deepEqual(child.recordParent, nested.recordParent);
      assert.deepEqual(
        result.routes.filter((route) => route.bulk).map((route) => route.id),
        [
          "POST /bulk/api/orders/bulk-lines/bulk",
          "PATCH /bulk/api/orders/bulk-lines/bulk/archive",
          "PATCH /bulk/api/orders/bulk-lines/bulk/restore",
          "PATCH /bulk/api/orders/bulk-lines/bulk",
          "DELETE /bulk/api/orders/bulk-lines/bulk",
        ],
      );
    }
    for (const rows of [
      ["GET orders/bulk-lines/lookup"],
      ["GET orders/{lineId}"],
      ["POST orders/bulk"],
      ["GET orders/misnamed"],
      ["GET other/bulk-lines"],
      ["GET " + mount, "POST other/bulk-lines"],
      ["GET " + mount, "POST " + mount + "-v2"],
      ["GET " + mount, "GET " + mount + "/{otherId}"],
    ])
      assert.equal(read(rows).modules[0].base, undefined, rows.join(", "));
    assert.equal(read(["GET " + mount], [nested]).modules[0].base, undefined);
    for (const recordParent of [
      { module: "other", field: "order" },
      { module: "order", field: "privateKey" },
      { module: "order", field: "constructor" },
      { module: "order", field: "note" },
    ]) {
      const child = { ...nested, fields: [{ name: "note", type: "string" }], recordParent };
      assert.equal(read(["GET " + mount], [child, parent]).modules[0].recordParent, undefined);
    }
    assert.throws(() => read(["GET orders/lookup"]), /Ambiguous/);
    assert.throws(() => read(["GET " + mount, "GET " + mount]), /Ambiguous/);
  });
}

test("API contracts use exact public generated routes and never add a permission or a field", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-api-contract-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "docs"));
  const docs = path.join(root, "docs/API.md");
  const route = "| GET | `/api/v1/items/by-code` | item:lookup | Lookup |";
  const list = "| GET | `/api/v1/items` | item:view | List |";
  const summary = "| GET | `/api/v1/items/summary` | item:report | Summary |";
  fs.writeFileSync(docs, ["", "# API", "## item", list, route, summary, ""].join("\n"));
  const projection = { filters: { code: "sku" }, columns: { price: "amount" }, limit: 12 };
  const customActions = {
    lookup: {
      target: "query",
      method: "GET",
      path: "by-code",
      permission: "item:lookup",
      builtin: "records",
      projection,
    },
  };
  const item = {
    name: "item",
    fields: [
      { name: "sku", type: "string" },
      { name: "amount", type: "integer" },
    ],
    behavior: { basePath: "items", customActions },
    handlerResponses: {
      summary: {
        method: "GET",
        path: "summary",
        permission: "item:report",
        output: { count: { type: "integer", required: true }, secret: { type: "string", required: true } },
      },
    },
  };
  const describe = () => catalogue(root, { runtime: "go", modules: [item] }, "/service");
  const lookup = () => describe().routes.find((r) => r.path === "/service/items/by-code");
  assert.equal(lookup().contract.read, "item:view");
  assert.deepEqual(lookup().contract.response, [{ name: "price", type: "integer" }]);
  assert.deepEqual(describe().routes.at(-1).contract.response, [
    { name: "count", type: "integer", required: true },
  ]);
  item.lockedColumns = ["amount"];
  assert.equal(lookup().contract?.response, undefined);
  assert.equal(lookup().contract?.query, undefined);
  delete item.lockedColumns;
  for (const change of [{ permission: "item:forged" }, { path: "new" }, { method: "POST" }]) {
    const prior = customActions.lookup;
    customActions.lookup = { ...prior, ...change };
    assert.equal(lookup().contract, undefined);
    assert.deepEqual(describe().grants, ["item:lookup", "item:report", "item:view"]);
    customActions.lookup = prior;
  }
  fs.writeFileSync(docs, ["", "# API", "## item", summary, ""].join("\n"));
  assert.equal(describe().routes.length, 1);
  assert.deepEqual(describe().routes[0].contract?.response, [
    { name: "count", type: "integer", required: true },
  ]);
});
