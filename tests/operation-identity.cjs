const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { operationDirectory } = require("../gui/architecture");

test("operation keys follow persisted module identity through moves, renaming and mount changes", () => {
  const resource = randomUUID(), other = randomUUID();
  const route = (module, method, path) => ({module,method,path:"/api/v1/"+path,id:method+" /api/v1/"+path});
  const view = (owner,name,id,base,key) => operationDirectory(
    [{ service:owner,name,id }],owner,
    [route(name,"GET",base),route(name,"GET",base+"/{"+key+"}"),route(name,"POST",base),route(name,"GET",base+"/{"+key+"}/audit")]
  ).map(r => r.operationKey);
  const before = view("sales","order/line",resource,"orders/lines","lineId");
  assert.equal(new Set(before).size,4);
  assert.ok(before.every(key=>key.startsWith(resource+"/")));
  assert.deepEqual(view("bills","invoice/charge",resource,"bills/charges","chargeId"),before);
  assert.ok(view("bills","order/line",other,"orders/lines","lineId").every(key=>!before.includes(key)));
  const entry=route("order","GET","orders");
  assert.equal(operationDirectory([],"sales",[entry])[0].operationKey,undefined);
  assert.throws(()=>operationDirectory([{service:"sales",name:"order",id:resource}],"sales",[entry,entry]));
});
