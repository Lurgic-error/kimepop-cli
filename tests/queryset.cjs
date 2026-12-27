const test = require("node:test");
const assert = require("node:assert/strict");
const { query, any, all, not, condition: q } = require("../templates/core/utils/query.mjs");
const rows = [
  { id: "a", region: "west", units: 10, secret: 2 },
  { id: "b", region: "west", units: 2 },
  { id: "c", region: "east", units: 4 },
  { id: "d", region: null, units: 0 },
];
const source = () => query(rows, ["id", "region", "units"]);
test("branches remain lazy and independent and reject private fields even on empty input", () => {
  const root = source();
  const branch = root
    .filter(any(q("units", "gte", 10), all(q("region", "exact", "east"), not(q("units", "in", [1, 2])))))
    .orderBy("-units")
    .values("id");
  assert.deepEqual(branch.list(), [{ id: "a" }, { id: "c" }]);
  assert.equal(root.count(), 4);
  assert.equal(root.exclude(q("region", "isnull", true)).count(), 3);
  assert.deepEqual(root.orderBy("units").slice(1, 3).values("id").list(), [{ id: "b" }, { id: "c" }]);
  assert.equal(root.values("region").distinct().count(), 3);
  assert.equal(root.filter(q("region", "icontains", "EAST")).exists(), true);
  assert.deepEqual(root.first(), { id: "a", region: "west", units: 10 });
  for (const bad of ["secret", "constructor", "__proto__", "region.x"]) {
    assert.throws(() =>
      query([], ["id"])
        .filter(q(bad, "exact", ""))
        .list(),
    );
    assert.throws(() => root.orderBy(bad).list());
  }
  assert.throws(() => root.filter(q("id", "raw", "")).list());
  assert.throws(() => root.slice(-1).list());
});
test("group, aggregate, filter groups, order and project", () => {
  assert.deepEqual(
    source()
      .groupBy("region")
      .aggregate({
        total: ["sum", "units"],
        n: ["count"],
        average: ["avg", "units"],
        low: ["min", "units"],
        high: ["max", "units"],
      })
      .having(q("n", "gt", 1))
      .list(),
    [{ region: "west", total: 12, n: 2, average: 6, low: 2, high: 10 }],
  );
  assert.deepEqual(
    query([], ["n"])
      .aggregate({ n: ["count"], total: ["sum", "n"] })
      .first(),
    { n: 0, total: null },
  );
  assert.throws(() =>
    source()
      .aggregate({ s: ["sum", "region"] })
      .list(),
  );
});
test("join only projected inputs, support left joins and reject ambiguous identities", () => {
  const labels = query([{ key: "west", name: "West", private: "x" }], ["key", "name"]);
  assert.deepEqual(source().join(labels, "region", "key", { area: "name" }).values("id", "area").list(), [
    { id: "a", area: "West" },
    { id: "b", area: "West" },
  ]);
  assert.equal(
    source()
      .join(labels, "region", "key", { area: "name" }, "left")
      .filter(q("area", "isnull", true))
      .count(),
    2,
  );
  assert.throws(() => source().join(labels, "region", "key", { area: "private" }).list());
  assert.throws(() =>
    source()
      .join(query([{ key: 1 }, { key: 1 }], ["key"]), "units", "key", { x: "key" })
      .list(),
  );
});
test("query work is bounded across joined branches and refuses malformed rows", () => {
  let long = source();
  for (let i = 0; i < 32; i++) long = long.values("id");
  assert.throws(() => long.join(long, "id", "id", { duplicate: "id" }).list());
  assert.throws(() => query([2], ["id"]).list());
  assert.throws(() =>
    query([{}], ["id"])
      .filter(any(...Array(2)))
      .list(),
  );
  const values = ["a", "b"];
  const branch = source().filter(q("id", "in", values));
  values.push("d");
  assert.equal(branch.count(), 2);
});
test("set and membership subqueries are ordered, projection-bound and null-safe", () => {
  const keys = source().values("region");
  const list = query([{ region: "east" }, { region: "north" }, { region: null }], ["region"]);
  assert.deepEqual(
    keys
      .union(list)
      .list()
      .map((r) => r.region),
    ["west", "east", null, "north"],
  );
  assert.deepEqual(
    keys
      .intersection(list)
      .list()
      .map((r) => r.region),
    ["east", null],
  );
  assert.deepEqual(keys.difference(list).list(), [{ region: "west" }]);
  assert.deepEqual(source().inQuery("region", list, "region").values("id").list(), [{ id: "c" }]);
  assert.throws(() => source().union(list));
  assert.throws(() => source().inQuery("region", list, "secret"));
  const big = query(Array(5001).fill({ x: 0 }), ["x"]);
  assert.throws(() => big.difference(big).list());
});

test("approved snapshot is stable after the source or returned rows change", () => {
  const input = [{ units: 5 }];
  const branch = query(input, ["units"]);
  input[0].units = 9;
  input.push({ units: 13 });
  branch.first().units = 2;
  assert.deepEqual(branch.list(), [{ units: 5 }]);
});
test("windows preserve ordered rows, partition ties and reject private expressions", () => {
  const data = query(
    [5, 2, 5, 4, null].map((n, i) => ({ n, part: i === 3 ? "b" : "a" })),
    ["n", "part"],
  );
  const result = data
    .window("position", "rank", ["part"], ["-n"])
    .window("dense", "dense_rank", ["part"], ["-n"])
    .window("row", "row_number", ["part"], ["-n"])
    .window("total", "running_sum", ["part"], ["-n"], "n");
  assert.deepEqual(
    result.list().map((r) => [r.position, r.dense, r.row, r.total]),
    [
      [1, 1, 1, 5],
      [1, 1, 2, 10],
      [1, 1, 1, 4],
      [3, 2, 3, 12],
      [4, 3, 4, 12],
    ],
  );
  assert.equal(data.first().position, undefined);
  assert.throws(() => data.window("n", "rank", [], ["n"]).list());
  assert.throws(() => data.window("x", "running_sum", [], ["n"], "secret").list());
  assert.throws(() => data.window("x", "rank", ["secret"], ["n"]).list());
  assert.throws(() => data.window("x", "rank", [], []).list());
  assert.throws(() => data.window("x", "running_sum", [], ["n"], "part").list());
});

test("retrieve only approved snapshot rows and reject ambiguous batch identities", () => {
  const ordered = source().orderBy("-units").slice(1, 3);
  assert.deepEqual(ordered.valuesList("id"), ["c", "b"]);
  assert.equal(ordered.last().id, "b");
  assert.equal(ordered.get(q("id", "exact", "c")).units, 4);
  assert.throws(() => source().get(), { code: "MULTIPLE_ROWS" });
  assert.throws(() => ordered.get(q("id", "exact", "a")), { code: "NO_ROWS" });
  assert.equal(source().slice(0, 0).last(), null);
  const indexed = ordered.inBulk("id");
  assert.deepEqual([...indexed.keys()], ["c", "b"]);
  indexed.get("b").units = 999;
  assert.equal(ordered.inBulk("id").get("b").units, 2);
  assert.throws(() => source().inBulk("region"));
  assert.throws(() => source().slice(0, 0).inBulk("secret"));
  assert.throws(() => source().slice(0, 0).valuesList("secret"));
  assert.throws(() => source().get(q("secret", "exact", 1)));
});
