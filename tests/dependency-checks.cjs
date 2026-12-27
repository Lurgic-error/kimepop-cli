const assert = require("node:assert/strict");
const test = require("node:test");

function fixture(names = ["accounts", "billing", "claims", "dispatch"]) {
  return {
    services: names.map((name) => ({ id: "id-" + name, name })),
    integrations: [],
    relations: [],
  };
}
const deliver = (source, target, id = source + "-" + target, opts = {}) => ({
  source,
  target,
  id,
  enabled: true,
  sourceModule: "record",
  targetModule: "entry",
  tenant: "first",
  organization: "",
  trigger: "create",
  ...opts,
});

test("single intermediaries have a real directed path witness, including cycles and parallel edges", async () => {
  const { contractReview, singleRelays } = await import("../gui/web/project-model.mjs");
  const graph = fixture();
  graph.integrations.push(
    deliver("accounts", "billing"),
    deliver("billing", "claims"),
    deliver("billing", "accounts"),
    deliver("accounts", "billing", "second"),
    deliver("accounts", "claims", "direct", { enabled: false }),
    deliver("claims", "accounts"),
  );
  const before = structuredClone(graph);
  assert.deepEqual(singleRelays(graph), [
    { source: "claims", via: "accounts", target: "billing" },
    { source: "accounts", via: "billing", target: "claims" },
  ]);
  assert.deepEqual(graph, before);
  graph.integrations.push(deliver("accounts", "dispatch"), deliver("dispatch", "claims"));
  assert.ok(!singleRelays(graph).some((r) => r.via === "billing"));
  assert.ok(!singleRelays(graph).some((r) => r.via === "dispatch"));
  graph.integrations[4].enabled = true;
  graph.integrations.splice(-2);
  assert.deepEqual(singleRelays(graph), [{ source: "claims", via: "accounts", target: "billing" }]);
  graph.integrations = [deliver("accounts", "billing"), deliver("billing", "accounts")];
  assert.deepEqual(singleRelays(graph), []);
});

test("overlapping creates match both owners, modules, the triggering operation and scope", async () => {
  const { contractReview, singleRelays } = await import("../gui/web/project-model.mjs");
  const graph = fixture();
  graph.integrations.push(
    deliver("accounts", "billing", "event", { protocol: "event" }),
    deliver("accounts", "billing", "rest", { protocol: "rest" }),
  );
  for (const [name, value] of Object.entries({
    source: "claims",
    target: "claims",
    sourceModule: "address",
    targetModule: "note",
    trigger: "changeStatus",
    tenant: "second",
    organization: "South",
    enabled: false,
  })) {
    graph.integrations.push(deliver("accounts", "billing", name, { [name]: value }));
  }
  assert.deepEqual(contractReview(graph).duplicates, ["event, rest"]);
});

test("contract checks distinguish proposals, missing contracts, permissions, data access and parallel versions", async () => {
  const { contractReview, singleRelays } = await import("../gui/web/project-model.mjs");
  const graph = fixture();
  const relation = (id, props) => ({
    from: "id-claims",
    to: "id-accounts",
    kind: "http",
    contract: "submit",
    method: "POST",
    path: "/records",
    permission: "record:create",
    version: "1",
    proposal: false,
    id,
    ...props,
  });
  graph.relations.push(
    relation("missing", { contract: "", permission: "" }),
    relation("first", {}),
    relation("second", { version: "2", from: "id-billing" }),
    relation("proposal", { version: "3", proposal: true, permission: "" }),
    relation("data", { kind: "data", permission: "" }),
    relation("rpc", { kind: "rpc", permission: "" }),
    relation("alternate", { path: "/other", version: "2" }),
    relation("elsewhere", { to: "id-billing", version: "2" }),
    relation("later", { proposal: true, contract: "" }),
  );
  const result = contractReview(graph);
  assert.deepEqual(result.noContract, ["claims → accounts"]);
  assert.deepEqual(result.noPermission, ["claims → accounts", "claims → accounts · submit"]);
  assert.deepEqual(result.data, ["claims → accounts · submit"]);
  assert.deepEqual(result.versions, ["accounts · submit · 1, 2"]);
  graph.relations = graph.relations.filter((r) => r.id !== "second");
  assert.deepEqual(contractReview(graph).versions, []);
  graph.relations.push(relation("provider", { to: "external:accounts", version: "2" }));
  assert.deepEqual(contractReview(graph).versions, []);
  assert.deepEqual(singleRelays(graph), []);
});

test("a service map with 100 owners and 5,000 enabled deliveries has no unique intermediate on its redundant paths", async () => {
  const { contractReview, singleRelays } = await import("../gui/web/project-model.mjs");
  const names = Array.from({ length: 100 }, (_, i) => "svc" + i);
  const graph = fixture(names);
  for (let i = 0; i < 100; i++)
    for (let j = 1; j <= 50; j++) graph.integrations.push(deliver(names[i], names[(i + j) % 100]));
  assert.deepEqual(singleRelays(graph), []);
});

test("every four-service directed graph agrees with removing each service and comparing all reachable pairs", async () => {
  const { singleRelays } = await import("../gui/web/project-model.mjs");
  const a = fixture(),
    names = a.services.map((s) => s.name);
  const all = names.flatMap((from) => names.filter((to) => to !== from).map((to) => deliver(from, to)));
  function reachable(omit) {
    const edges = a.integrations.filter((e) => e.source !== omit && e.target !== omit);
    const pairs = new Set(edges.map((e) => e.source + "/" + e.target));
    for (const via of names)
      for (const from of names)
        for (const to of names)
          if (pairs.has(from + "/" + via) && pairs.has(via + "/" + to)) pairs.add(from + "/" + to);
    return pairs;
  }
  for (let mask = 0; mask < 1 << all.length; mask++) {
    a.integrations = all.filter((_, i) => mask & (1 << i));
    const actual = singleRelays(a),
      before = reachable();
    for (const via of names) {
      const after = reachable(via);
      const broken = [...before].filter((pair) => {
        const [from, to] = pair.split("/");
        return from !== via && to !== via && from !== to && !after.has(pair);
      });
      const witnesses = actual.filter((r) => r.via === via);
      assert.equal(witnesses.length, Number(broken.length > 0), "graph " + mask + " via " + via);
      if (witnesses.length) assert.ok(broken.includes(witnesses[0].source + "/" + witnesses[0].target));
    }
  }
});

test("a provider outage crosses synchronous calls once and stops at a durable delivery", async () => {
  const { outageImpact } = await import("../gui/web/project-model.mjs");
  const graph = fixture();
  const call = (from,to,props={}) => ({from:"id-"+from,to:"id-"+to,kind:"http",...props});
  graph.relations.push(call("billing","accounts"),call("billing","accounts"),
    call("claims","billing",{kind:"rpc"}),call("accounts","claims"),
    call("dispatch","accounts",{kind:"event"}),call("dispatch","billing",{proposal:true}));
  graph.integrations.push(deliver("dispatch","billing","deferred",{retries:3}),
    deliver("accounts","claims","inactive",{enabled:false}),deliver("billing","dispatch"));
  const before = structuredClone(graph);
  assert.deepEqual(outageImpact(graph,"accounts"),{
    callers:["billing → accounts","claims → billing → accounts"],
    queued:["dispatch → billing · deferred · up to 4 attempts"]
  });
  graph.relations.push(call("claims","accounts"));
  assert.deepEqual(outageImpact(graph,"accounts").callers,["billing → accounts","claims → accounts"]);
  assert.throws(()=>outageImpact(graph,"unknown"),/service/);
  graph.relations.pop();
  assert.deepEqual(graph,before);
});

test("possible duplicate functionality requires the same contract, operation and version across providers",async()=>{
 const {contractReview}=await import("../gui/web/project-model.mjs");
 const graph=fixture();
 const call={kind:"http",contract:"approve",method:"POST",path:"/cases",version:"1",from:"id-dispatch",to:"id-billing"};
 graph.relations=[call,{...call,from:"id-accounts"},...[
   {path:"/reports"},{contract:"submit"},{version:"2"},{proposal:true},{method:"GET"}
 ].map(other=>({...call,to:"id-claims",...other}))];
 assert.deepEqual(contractReview(graph).sameOperation,[]);
 graph.relations.push({...call,to:"id-claims"});
 assert.deepEqual(contractReview(graph).sameOperation,["approve · 1 · POST /cases · billing, claims"]);
});

test("contract review distinguishes unknown, explicitly absent and documented protections",async()=>{
 const {contractReview,validateArchitecture,ownersOf}=await import("../gui/web/project-model.mjs");
 const {scenario}=await import("../examples/designer/scenario.mjs");
 const d=scenario(), a=d.architecture;
 const edge=a.relations[0];
 const validate=()=>validateArchitecture(a,ownersOf(d),d.modules);
 const report=()=>contractReview(a);
 assert.deepEqual(report().anonymous,[]);
 assert.deepEqual(report().noHandler,[]);
 edge.safeguards={authentication:"none",failure:"none",access:"denied"};
 assert.doesNotThrow(validate);
 const expected=["alpha → beta · place"];
 assert.deepEqual(report().anonymous,expected);
 assert.deepEqual(report().noHandler,expected);
 assert.deepEqual(report().denied,expected);
 edge.proposal=true;
 for(const key of ["denied","anonymous","noHandler","database"])assert.deepEqual(report()[key],[]);
 edge.proposal=false;
 edge.safeguards={authentication:"mtls",failure:"queue",access:"database"};
 assert.deepEqual(report().database,expected);
 assert.deepEqual(report().anonymous,[]);
 assert.deepEqual(report().noHandler,[]);
 const original=edge.safeguards;
 for(const invalid of [null,{},[],{...original,access:"public"},{...original,failure:"yes"},{...original,authentication:"other"},{...original,value:"unexpected"}]){
   edge.safeguards=invalid;
   assert.throws(validate,/safeguard/i);
 }
});
