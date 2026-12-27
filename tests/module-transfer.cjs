const test = require("node:test");
const assert = require("node:assert/strict");

async function setup() {
  const { starter, plan, projectModel, readDesign } = await import("../gui/web/design.mjs");
  const { reviewTransfer } = await import("../gui/web/module-transfer.mjs");
  const d = starter();
  d.nodeDatabase = d.database = "sqlite";
  d.modules[2].service = "vendors";
  d.serviceProfiles = [{ name: "vendors", runtime: "node", database: "sqlite" }];
  d.modules.push({ ...structuredClone(d.modules[1]), name: "product/line" });
  d.architecture = projectModel.architectureFor(d);
  return { d, reviewTransfer, plan, readDesign };
}
test("logical domain assignments survive service moves and prefixed copies without implicit relabeling", async () => {
  const { d, reviewTransfer, readDesign } = await setup();
  d.architecture.services[0].domains = ["Catalog", "Unrelated"];
  d.architecture.resources.find(m=>m.name==="product").logicalDomain="Catalog";
  for(const copy of [true,false]) {
    const req={source:d.name,target:"vendors",module:"product",copy,...(copy?{prefix:"mirror"}:{})};
    const isolated=structuredClone(d);
    assert.throws(()=>reviewTransfer(isolated,req),/Catalog.*vendors/i);
    assert.deepEqual(isolated,d);
    isolated.architecture.services[1].domains=["Catalog"];
    for(const create of [false,true]){
      const target=create?"copies":"vendors";
      const result=reviewTransfer(isolated,{...req,create,target});
      const {architecture:a}=readDesign(JSON.stringify(result.next));
      assert.deepEqual(a.services.find(s=>s.name===target).domains,["Catalog"]);
      const dest=a.resources.filter(m=>m.service===target&&m.logicalDomain);
      assert.equal(dest.length,1);
      assert.equal(dest[0].name,copy?"mirrorProduct":"product");
      assert.equal(dest[0].logicalDomain,"Catalog");
      assert.equal(a.resources.filter(m=>m.logicalDomain).length,copy?2:1);
    }
  }
});
test("bounded parent and polymorphic links stay with their own module across moves and prefixed copies", async () => {
  const { d, reviewTransfer, plan, readDesign } = await setup();
  const { field, projectModel } = await import("../gui/web/design.mjs");
  const product = d.modules[0];
  product.fields.push({
    ...field("parentProductId", "ref"),
    arg: product.name,
    options: { hierarchyDepth: 3 },
  });
  product.fields.push({ ...field("related", "polymorphicRef"), arg: product.name });
  d.architecture = projectModel.architectureFor(d);
  const before = structuredClone(d);
  for (const copy of [false, true]) {
    const changed = reviewTransfer(d, {
      source: d.name,
      module: product.name,
      target: "vendors",
      copy,
      ...(copy && { prefix: "mirror" }),
    });
    const reopened = readDesign(JSON.stringify(changed.next));
    const name = copy ? "mirrorProduct" : "product";
    const moved = reopened.modules.find((m) => m.name === name && m.service === "vendors");
    assert.equal(moved.fields.find((f) => f.name === "parentProductId").arg, name);
    assert.equal(moved.fields.find((f) => f.name === "parentProductId").options.hierarchyDepth, 3);
    assert.equal(moved.fields.find((f) => f.name === "related").arg, name);
    assert.equal(plan(reopened).modules.filter((m) => m.service === "vendors").length, 3);
    assert.deepEqual(d, before);
  }
});
test("module transfers move a whole family with stable identity and require a compatible destination", async () => {
  const { d, reviewTransfer, plan, readDesign } = await setup();
  const previous = structuredClone(d);
  const req = { source: d.name, target: "vendors", module: "product" };
  const review = reviewTransfer(d, req);
  assert.deepEqual(review.names, ["product", "product/line"]);
  assert.equal(review.source.runtime, "go");
  assert.equal(review.destination.runtime, "node");
  assert.equal(review.destination.database, "sqlite");
  assert.deepEqual(d, previous, "Review must be non-mutating");
  const reopened = readDesign(JSON.stringify(review.next));
  assert.equal(plan(reopened).modules.filter((m) => m.service === "vendors").length, 3);
  for (const name of review.names) {
    const old = d.architecture.resources.find((m) => m.name === name);
    assert.deepEqual(
      reopened.architecture.resources.find((m) => m.name === name),
      { ...old, service: "vendors" },
    );
  }
  for (const change of [
    { target: d.name },
    { target: "unknown" },
    { module: "product/line" },
    { source: "vendors" },
    { target: "../x", create: true },
    { module: "unknown" },
  ])
    assert.throws(() => reviewTransfer(d, { ...req, ...change }));
  d.architecture.services[1].archived = true;
  assert.throws(() => reviewTransfer(d, req), /archiv/i);
});
test("a reviewed copy never rebinds a source relationship to a different service's namesake", async () => {
  const { d, reviewTransfer, readDesign, plan } = await setup();
  const req = { source: d.name, target: "vendors", module: "product" };
  d.modules[0].fields.push({
    type: "ref",
    arg: "category",
    required: false,
    array: false,
    name: "productType",
  });
  const { projectModel } = await import("../gui/web/design.mjs");
  d.architecture = projectModel.architectureFor(d);
  for (const copy of [true, false])
    assert.throws(() => reviewTransfer(d, { ...req, copy }), /product\.productType.*category/);
  assert.throws(() => reviewTransfer(d, { ...req, module: "category" }), /product\.productType.*category/);
  const copy = reviewTransfer(d, { ...req, module: "category", copy: true });
  assert.equal(copy.kept.length, 1);
  const owners = copy.next.architecture.resources.filter((m) => m.name === "category");
  assert.equal(owners.length, 2);
  assert.notEqual(owners[0].id, owners[1].id);
  const reopen = readDesign(JSON.stringify(copy.next));
  assert.equal(plan(reopen).modules.length, 5);
  assert.throws(() => reviewTransfer(reopen, req), /product\.productType.*category/);
  assert.throws(
    () => reviewTransfer(reopen, { ...req, module: "category", copy: true }),
    /already owns category/,
  );
  const duplicate = reviewTransfer(d, { source: d.name, target: "mirror", create: true, copy: true });
  assert.equal(duplicate.names.length, 3);
  const mirrored = duplicate.next.modules.filter((m) => m.service === "mirror");
  assert.equal(mirrored.find((m) => m.name === "product").fields.at(-1).arg, "category");
  mirrored[0].fields.at(-1).name = "anotherName";
  assert.equal(duplicate.next.modules[0].fields.at(-1).name, "productType");
});
test("copy prefixes rename each polymorphic target once even when it matches another source name", async () => {
  const { d, reviewTransfer, plan } = await setup();
  d.modules.push({ ...structuredClone(d.modules[1]), name: "vendorProduct" });
  d.modules[1].fields.push({
    name: "linkedItem",
    type: "polymorphicRef",
    arg: "product,vendorProduct",
    required: false,
    array: false,
  });
  const { projectModel } = await import("../gui/web/design.mjs");
  d.architecture = projectModel.architectureFor(d);
  plan(d);
  const copy = reviewTransfer(d, {
    source: d.name,
    target: "regional",
    create: true,
    copy: true,
    prefix: "vendor",
  });
  const linked = copy.next.modules
    .find((m) => m.service === "regional" && m.name === "vendorCategory")
    .fields.at(-1);
  assert.equal(linked.arg, "vendorProduct,vendorVendorProduct");
  assert.equal(d.modules[1].fields.at(-1).arg, "product,vendorProduct");
});
test("permissions, contract dependencies and named requirements cannot silently change owner", async () => {
  const { d, reviewTransfer, plan } = await setup();
  const req = { source: d.name, target: "vendors", module: "product" };
  const requirement = {
    id: "RF1",
    module: "product",
    service: d.name,
    criteria: "Approve an order",
    owner: "",
    operation: "",
    workflow: "",
    rule: "",
    test: "",
  };
  d.architecture.requirements.push(requirement);
  assert.throws(() => reviewTransfer(d, req), /RF1/);
  d.architecture.requirements = [];
  d.architecture.integrations.push({ id: "deliverOrder", source: d.name, sourceModule: "product" });
  assert.throws(() => reviewTransfer(d, req), /deliverOrder/);
  d.architecture.integrations = [];
  d.iam = "standalone";
  const { projectModel } = await import("../gui/web/design.mjs");
  d.architecture = projectModel.architectureFor(d);
  assert.throws(() => reviewTransfer(d, { ...req, copy: true }), /product.*permission|permission.*product/i);
  const copy = reviewTransfer(d, { ...req, copy: true, prefix: "vendor" });
  assert.deepEqual(copy.names, ["vendorProduct", "vendorProduct/vendorLine"]);
  assert.equal(plan(copy.next).modules.length, 6);
  d.modules[0].behavior = { permissions: { create: "sales:create" } };
  assert.throws(() => reviewTransfer(d, { ...req, copy: true, prefix: "vendor" }), /sales:create/);
  assert.throws(() => reviewTransfer(d, { ...req, target: "identity" }), /identity/i);
});
