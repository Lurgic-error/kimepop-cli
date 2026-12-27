const { test } = require("node:test");
const assert = require("node:assert/strict");
const { integrations } = require("./fixtures/service-links.json");
const model = () => import("../gui/web/map-views.mjs");
test("traffic joins scoped source counters only with a matching contract and version", async () => {
  const { decodeTraffic, collectTraffic } = await model();
  const link = integrations[0];
  const sample = {
    id: link.id,
    version: link.version,
    enabled: link.enabled,
    failed: 1,
    sent: 2,
    succeeded: 1,
    retried: 1,
    pending: 0,
    dead: 1,
    latencyMs: 0,
    breaker: "closed",
    lastStatus: 400,
  };
  const status = {
    service: link.source,
    integrations: [sample],
    traces: [{ id: link.id, operation: link.protocol, traceId: "forbidden" }],
  };
  const totals = decodeTraffic(link, status);
  assert.equal(totals.errorRate, 50);
  assert.equal(totals.latencyMs, 0);
  assert.equal(totals.observed, true);
  assert.doesNotMatch(JSON.stringify(totals), /forbidden|traceId/);
  for (const changes of [
    { service: link.target },
    { integrations: [] },
    { integrations: [sample, sample] },
    ...[
      { enabled: !link.enabled },
      { version: "other" },
      { id: "unknown" },
      { sent: "2" },
      { failed: -1 },
      { failed: 3 },
    ].map((delta) => ({ integrations: [{ ...sample, ...delta }] })),
  ])
    assert.equal(decodeTraffic(link, { ...status, ...changes }), null);
  const empty = decodeTraffic(link, {
    service: link.source,
    integrations: [
      { ...sample, sent: 0, succeeded: 0, failed: 0, dead: 0, retried: 0, lastStatus: 0, pending: 2 },
    ],
    traces: [],
  });
  assert.equal(empty.observed, false);
  assert.equal(empty.errorRate, null);
  assert.equal(empty.latencyMs, null);
  const remote = { ...link, source: "branch", id: "branch-invoice" };
  const another = { ...link, id: "secondary" };
  const signal = new AbortController();
  const calls = [];
  const result = await collectTraffic(
    [link, remote, another],
    async (name, op) => {
      calls.push(name);
      assert.deepEqual(op, { action: "integrationStatus" });
      if (name === "branch") throw Error("private reason");
      return status;
    },
    signal.signal,
  );
  assert.deepEqual(calls.sort(), ["branch", link.source].sort());
  assert.deepEqual(result.get(link.id), totals);
  assert.equal(result.get(remote.id), null);
  assert.equal(result.get(another.id), null);
  const late = await collectTraffic(
    [link],
    async () => {
      signal.abort();
      return status;
    },
    signal.signal,
  );
  assert.equal(late, null);
});
test("domain directory resolves nested and polymorphic fields only within one owner", async () => {
  const { domainDirectory } = await model();
  const { scenario } = await import("../examples/designer/scenario.mjs");
  const { modules, architecture:a } = scenario();
  a.services[1].domains.push("Accounting");
  a.resources.find(m=>m.name==="item0").logicalDomain="Operations";
  a.resources.find(m=>m.service==="beta"&&m.name==="entry").logicalDomain="Accounting";
  modules.find(m=>m.name==="item0").fields.push({
    type:"object", name:"lines", array:true, properties:[
      {name:"link",type:"polymorphicRef",arg:"entry,entry/detail"},
      {name:"local",type:"ref",arg:"item1",array:true},
    ],
  });
  const directory=domainDirectory(a,modules);
  assert.equal(directory.get("Operations").length,1);
  const [item]=directory.get("Operations");
  assert.equal(item.resource.name,"item0");
  assert.deepEqual(item.references.map(r=>[r.field,r.target,r.domain]),[
    ["lines.link","entry",undefined],["lines.link","entry/detail",undefined],["lines.local","item1",undefined],
  ]);
  assert.equal(directory.get("Accounting")[0].resource.service,"beta");
  assert.equal(directory.has("Independent"),false);
});
test("service summaries qualify repeated module names, nested references, permissions and workflow transitions", async () => {
  const { summarizeMap } = await model();
  const { scenario } = await import("../examples/designer/scenario.mjs");
  const { ownersOf } = await import("../gui/web/project-model.mjs");
  const design = scenario();
  design.modules[0].statuses = ["draft", "active", "closed"];
  design.modules[0].behavior = { permissions: { read: "entry:read" }, transitions: { draft: ["active"] } };
  design.modules[1].fields.push({
    name: "info",
    type: "object",
    properties: [{ type: "ref", name: "link", arg: "entry" }],
  });
  const counts = summarizeMap(ownersOf(design), design.modules);
  assert.equal(counts.get("alpha").modules.length, 25);
  assert.equal(counts.get("alpha").references.length, 2);
  assert.deepEqual(
    counts.get("alpha").flows.map((f) => f.text),
    ["draft → active"],
  );
  assert.deepEqual(
    counts.get("alpha").grants.map((f) => f.text),
    ["read · entry:read"],
  );
  assert.equal(counts.get("beta").grants.length, 0);
  assert.equal(counts.get("beta").references.length, 0);
});

test("usage review excludes unconfirmed versions, disabled links and work already queued",async()=>{
  const {inactiveDeliveries}=await import("../gui/web/map-views.mjs");
  const links=["unavailable","active","queued","failed","idle","disabled"].map(id=>({id,enabled:id!=="disabled"}));
  const idle={attempts:0,pending:0,dead:0};
  const data=new Map([["active",{...idle,attempts:1}],["queued",{...idle,pending:2}],["failed",{...idle,dead:1}],["idle",idle],["disabled",idle]]);
  assert.deepEqual(inactiveDeliveries(links,data).map(l=>l.id),["idle"]);
});

test("overlap repair keeps free neighbours, selected anchors and pins, reports fixed conflicts and is stable", async () => {
  const { separateOverlaps } = await model();
  const card = (x, y, extra) => Object.freeze({ x, y, w: 240, h: 120, ...extra });
  const rows = Object.freeze([
    card(0, 80),
    card(-144, 80, { selected: true }),
    card(0, 232),
    card(400, 80, { pinned: true }),
    card(420, 80, { pinned: true }),
    card(700, -88),
    card(700, -86, { selected: true }),
    card(700, -88, { selected: true }),
  ]);
  const { planned, conflicts } = separateOverlaps(rows);
  assert.deepEqual(conflicts, [3, 4]);
  for (const i of [1, 2, 3, 4, 6]) assert.deepEqual(planned[i], rows[i]);
  assert.deepEqual(planned[0], card(120, 80));
  const pairs = (boxes) =>
    boxes.flatMap(({ x, y, w, h }, i) =>
      boxes
        .slice(i + 1)
        .flatMap((b, j) =>
          b.x < x + w && x < b.x + b.w && b.y < y + h && y < b.y + b.h ? [[i, i + j + 1]] : [],
        ),
    );
  assert.deepEqual(pairs(planned), [[3, 4]]);
  assert.deepEqual(separateOverlaps(planned).planned, planned);
  assert.deepEqual(separateOverlaps([]), { planned: [], conflicts: [] });
  const pile = Array.from({ length: 122 }, (_, i) =>
    card(42, 15, { w: 245 + (i % 7), h: 104 + (i % 3) * 40 }),
  );
  const out = separateOverlaps(pile).planned;
  assert.equal(out.length, 122);
  assert.deepEqual(pairs(out), []);
  assert.ok(out.every(({ w, h }, i) => w === pile[i].w && h === pile[i].h));
});
