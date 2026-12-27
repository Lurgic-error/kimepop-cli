const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

async function model() {
  const { scenario } = await import("../examples/designer/scenario.mjs");
  const { dependencyReview } = await import("../gui/web/project-model.mjs");
  const { architecture: graph } = scenario();
  const [place, reserve] = graph.relations;
  return { graph, place, reserve, dependencyReview };
}

test("dependency review keeps distinct operations separate and identifies distinct versions per provider", async () => {
  const { graph, place, reserve, dependencyReview } = await model();
  const before = structuredClone(graph);
  const review = dependencyReview(graph);
  const next = { ...place, id: randomUUID(), proposal: true, version: "2" };
  const found = review(next);
  assert.equal(found.error, undefined);
  assert.deepEqual(
    found.versions.map((e) => e.id),
    [place.id],
  );
  assert.deepEqual(
    found.cycle.map((e) => e.contract),
    ["order.sent", "notify"],
  );
  assert.deepEqual(review({ ...next, contract: "check" }).versions, []);
  assert.deepEqual(review({ ...next, method: "GET" }).versions, []);
  assert.deepEqual(review({ ...next, path: "/other" }).versions, []);
  assert.deepEqual(review({ ...next, to: graph.services[7].id, resource: "", field: "" }).versions, []);
  assert.deepEqual(
    review({ ...next, from: graph.services[5].id }).versions.map((e) => e.id),
    [place.id],
  );
  assert.deepEqual(review({ ...next, version: "" }).versions, []);
  assert.match(review({ ...reserve, id: next.id }).error, /already recorded/);
  assert.deepEqual(graph, before);
});

test("a replaced edge is absent from its own version comparison and return path", async () => {
  const { graph, place, dependencyReview } = await model();
  graph.relations = [place];
  const review = dependencyReview(graph, place.id);
  assert.deepEqual(review({ ...place, version: "2" }).versions, []);
  assert.deepEqual(review({ ...place, from: place.to, to: place.from, resource: "", field: "" }).cycle, []);
  assert.match(review({ ...place, to: place.from }).error, /different/);
  assert.match(review({ ...place, to: randomUUID() }).error, /provider/);
  assert.match(review({ ...place, to: graph.services[3].id }).error, /owned by/);
  assert.match(review({ ...place, path: "not-a-path" }).error, /path/);
  assert.equal(review(place).error, undefined);
});

test("unresolved and proposed edges cannot close a documented return path", async () => {
  const { graph, place, dependencyReview } = await model();
  graph.relations[5].proposal = true;
  assert.deepEqual(dependencyReview(graph, place.id)(place).cycle, []);
  graph.relations[5].proposal = false;
  graph.relations[5].contract = "";
  assert.deepEqual(dependencyReview(graph, place.id)(place).cycle, []);
  const missing = dependencyReview(graph, place.id)({ ...place, contract: "" });
  assert.deepEqual(missing.versions, []);
  assert.equal(missing.error, undefined);
});
