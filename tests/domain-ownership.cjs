const test = require("node:test");
const assert = require("node:assert/strict");
let blank, checkPlacement, field, moduleSpec, plan, readDesign, lib;
test.before(async () => {
  lib = await import("../gui/web/design.mjs");
  ({ blank, checkPlacement, field, moduleSpec, plan, readDesign } = lib);
});

function family(runtime) {
  const parent = moduleSpec("order");
  const child = { ...moduleSpec("order/line"), fields: [field("item")] };
  const other = { ...moduleSpec("invoice"), service: "billing" };
  return {
    ...blank(),
    name: "shop",
    runtime,
    database: "sqlite",
    nodeDatabase: "sqlite",
    serviceProfiles: [{ name: "billing", runtime: runtime === "go" ? "node" : "go", database: "mysql" }],
    modules: [parent, child, other],
  };
}

for (const runtime of ["go", "node"]) {
  test(runtime + " checks the new implicit parent field before renaming a family", () => {
    const d = family(runtime);
    const parent = d.modules[0];
    parent.fields.push(field("customerId"));
    plan(d);
    const before = structuredClone(d);
    assert.throws(() => checkPlacement(d, parent, moduleSpec("item")), /order\/line.*item|item\/line.*item/);
    assert.throws(() => checkPlacement(d, parent, moduleSpec("customer")), /customerId/);
    assert.deepEqual(d, before);
  });

  test(runtime + " keeps direct and polymorphic links inside one service", () => {
    const d = family(runtime);
    const [parent, child, other] = d.modules;
    const target = {
      ...moduleSpec("customer"),
      fields: [{ ...field("contact", "polymorphicRef"), arg: "order,order/line" }],
    };
    d.modules.push(target);
    plan(d);
    const move = { ...moduleSpec("purchase"), service: "billing" };
    assert.throws(() => checkPlacement(d, parent, move), /customer.contact/);
    target.fields = [];
    child.fields.push({ ...field("recipient", "ref"), arg: "customer" });
    assert.throws(() => checkPlacement(d, parent, move), /order\/line.recipient/);
    child.fields.pop();
    other.fields.push(field()); // Unrelated unfinished work must not block a valid move.
    assert.doesNotThrow(() => checkPlacement(d, parent, move));
    assert.throws(() => checkPlacement(d, child, { ...child, service: "billing" }), /parent/i);
  });

  test(runtime + " validates the whole family against the destination adapter", () => {
    const d = family(runtime);
    const [parent, child] = d.modules;
    const move = { ...moduleSpec("purchase"), service: "billing" };
    if (runtime === "node") {
      child.fields.push(field("token", "encrypted"));
      plan(d);
      for (const database of ["mysql", "mongodb"]) {
        d.serviceProfiles[0].database = database;
        assert.doesNotThrow(() => checkPlacement(d, parent, move));
      }
      for (const database of ["oracle", "sqlserver"]) {
        d.serviceProfiles[0].database = database;
        assert.throws(() => checkPlacement(d, parent, move), /encrypted fields/);
      }
      d.serviceProfiles[0].database = "mysql";
      child.fields = [];
      child.name = "order/vendor";
      assert.throws(() => checkPlacement(d, parent, move), /reserved by Go/);
    } else {
      child.behavior = { auditTrail: true };
      plan(d);
      assert.throws(() => checkPlacement(d, parent, move), /Record history/);
    }
  });
}

test("a long polymorphic target list saved by the field picker can be reopened", () => {
  const d = family("node");
  const names = Array.from({ length: 9 }, (_, i) => "project" + i + "x".repeat(54));
  d.modules.push(...names.map(moduleSpec));
  const target = { ...field("target", "polymorphicRef"), arg: names.join(",") };
  d.modules[0].fields.push(target);
  assert.ok(target.arg.length > 512);
  plan(d);
  assert.deepEqual(readDesign(JSON.stringify(d)), d);
  target.arg = names[0] + "," + names[0];
  assert.throws(() => plan(d), /distinct/);
});

test("older drafts with up to 256 direct starter fields remain readable", () => {
  const d = family("go");
  const fields = (d.modules[0].fields = Array.from({ length: 256 }, (_, i) => field("code" + i)));
  const reopened = readDesign(JSON.stringify(d));
  assert.deepEqual(reopened, d);
  plan(reopened);
  fields.push(field("beyond"));
  assert.throws(() => readDesign(JSON.stringify(d)));
});
