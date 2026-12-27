const test = require("node:test");
const assert = require("node:assert/strict");
const { services, integrations } = require("./fixtures/service-links.json");
const { integrationFiles } = require("../gui/integrations");

test("each workspace service gets only its own typed clients and public contracts", () => {
  const go = integrationFiles(services, integrations, "orders");
  const node = integrationFiles(services, integrations, "invoicing");
  const files = (out, key) => JSON.parse(out["integrations/" + key + ".json"]);
  assert.deepEqual(files(go, "contracts"), { version: 1, service: "orders", integrations });
  assert.deepEqual(files(node, "contracts").integrations, integrations);
  assert.ok(files(go, "openapi").paths["/api/v1/invoices"].post);
  assert.ok(files(node, "asyncapi").channels["orders.created"].subscribe);
  assert.match(String(go["integrations/client.go"]), /\*int64/);
  assert.match(String(node["integrations/client.d.ts"]), /quantity\??"?\??: number/);
  assert.ok(
    node["integrations/client.js"] &&
      node["integrations/client.test.cjs"] &&
      go["integrations/client_test.go"],
  );
  assert.deepEqual(integrationFiles(services, integrations, "other"), {});
  assert.deepEqual(integrationFiles(services, [], "orders"), {});
  assert.equal(
    files(integrationFiles(services, [{ ...integrations[0], enabled: undefined }], "orders"), "contracts")
      .integrations[0].enabled,
    false,
  );
});

test("connector names, ownership, permission, safe values and linkage are checked before writing", () => {
  const invalid = [
    { id: "../link" },
    { version: 0 },
    { trigger: "unused" },
    { sourceModule: "invoice" },
    { targetModule: "order" },
    { target: "other" },
    { protocol: "http" },
    { timeoutMs: 0 },
    { method: "DELETE" },
    { path: "https://example.invalid" },
    { path: "/api/../auth" },
    { permission: "*" },
    { permission: "role:assign" },
    { credentials: "unsafe" },
    { mappings: [] },
    { mappings: [{ from: "password", to: "user", type: "string" }] },
    { mappings: [{ from: "code", to: "__proto__", type: "string" }] },
    { mappings: [{ from: "count", to: "count", type: "integer", transform: "trim" }] },
    { mappings: [{ from: "count", to: "count", type: "integer", password: "unsafe" }] },
    { mappings: [integrations[0].mappings[0], integrations[0].mappings[0]] },
  ];
  for (const change of invalid) {
    assert.throws(
      () => integrationFiles(services, [{ ...integrations[0], ...change }], "orders"),
      undefined,
      JSON.stringify(change),
    );
  }
  assert.throws(() =>
    integrationFiles(services, [...integrations, { ...integrations[0], id: "record_invoice" }], "orders"),
  );
});

test("only senders expose a replaceable interface for each owned delivery",()=>{
  const generate=(runtime,options={})=>integrationFiles(services.map(s=>({...s,runtime})),
    [{...integrations[0],...options}],"orders");
  const ordinary=String(generate("go")["integrations/senders.go"]);
  assert.match(ordinary,/type Sender_record_invoice interface/);
  assert.match(ordinary,/var _ Sender_record_invoice = ServiceClient\{\}/);
  assert.match(String(generate("go",{ordered:true})["integrations/senders.go"]),/deliveryID, stream string, sequence int/);
  const receipt={protocol:"rest",topic:"",receiptField:"externalReceipt"};
  assert.match(String(generate("go",receipt)["integrations/senders.go"]),/\(Receipt_record_invoice, error\)/);
  const types=String(generate("node",receipt)["integrations/senders.d.ts"]);
  assert.match(types,/export interface Sender_record_invoice/);
  assert.match(types,/send_record_invoice: typeof client.send_record_invoice/);
  assert.equal(integrationFiles(services,integrations,"invoicing")["integrations/senders.d.ts"],undefined);
});

test("a queue belongs to one sender and one receiving contract", () => {
  const queue = {...integrations[0],protocol:"queue",topic:"orders.work"};
  const build = records => integrationFiles(services,records,"orders");
  const channel = JSON.parse(build([queue])["integrations/asyncapi.json"]).channels[queue.topic];
  assert.equal(channel.publish.message.oneOf[0].payload["x-kimepop-queue"],queue.topic);
  for(const topic of ["","a/b","two names"]) assert.throws(()=>build([{...queue,topic}]));
  assert.throws(()=>build([queue,{...queue,id:"double"}]),/unique queue name/);
  for (const clientCredentials of [false, "true", {}, null]) assert.throws(()=>build([{...queue,clientCredentials}]));
  assert.doesNotThrow(()=>build([queue,{...queue,id:"other",topic:"other.work"}]));
});

test("follow-up delivery pins an incoming version, scope and owned module", () => {
 const prior = integrations[0];
 const next = {...prior,source:prior.target,sourceModule:"invoice",target:prior.source,targetModule:"order",
   id:"follow-up",afterDelivery:prior.id+"@1",topic:"invoice.confirmed",protocol:"queue",
   path:"/api/v1/orders",permission:"order:create",mappings:[{from:"reference",to:"code",type:"string",required:true,transform:"copy"}]};
 const emit = (patch,base=prior)=>integrationFiles(services,[base,{...next,...patch}],"invoicing");
 assert.match(emit({})["integrations/asyncapi.json"].toString(),/x-after-delivery/);
 for (const patch of [{afterDelivery:""},{afterDelivery:prior.id+"@2"},{tenant:"other"},{trigger:"update"},{afterDelivery:"missing@1"}]) {
   assert.throws(()=>emit(patch));
 }
 assert.throws(()=>emit({}, {...prior,enabled:false}));
 assert.throws(()=>emit({}, {...prior,afterDelivery:"follow-up@1"}));
});

test("a compensation requires the same source record, mapping, owner and original transition",()=>{
 const first={...integrations[0],trigger:"changeStatus",transition:["open","held"]};
 const reversal={...first,id:"undo",compensates:first.id+"@1",transition:["failed","open"],topic:"undo.held"};
 const emit=patch=>integrationFiles(services,[first,{...reversal,...patch}],"orders");
 assert.match(emit({})["integrations/asyncapi.json"].toString(),/x-compensates/);
 for (const patch of [{compensates:""},{compensates:"undo@1"},{compensates:first.id+"@2"},{tenant:"other"},
  {transition:["held","failed"]},{mappings:first.mappings.slice(0,1)}]) assert.throws(()=>emit(patch));
});
