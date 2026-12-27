// Only the private console store is touched. The paired browser test creates
// real services for grants and record writes.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

test("Studio recovers the exact private version from a receipt after later uploads and host restart", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-versions-"));
  const root = path.join(temp, "project"), stateDir = path.join(temp, "store");
  fs.mkdirSync(root);
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const project = { design: { name: "fixture", runtime: "node", modules: [] }, revision: "source" };
  const open = () => require("../gui/operations")({root, stateDir, read: () => project, env: () => ({})});
  let host = open();
  t.after(async () => {
    await host.close();
    fs.rmSync(temp,{ recursive: true, force: true });
  });
  const send = (action, extras={}) => host.handle({action,revision:project.revision,...extras});
  const submit = async (data, version) => {
    const {id} = await send("reserveOperation",{operation:"upload"});
    const request = {id, name:"fixture.txt", type:"text/plain", data:Buffer.from(data).toString("base64"),
      prepared:true, confirmed:true, version};
    const result = await send("upload",request);
    return {id, request, result};
  };
  const first = await submit("original",1);
  const initial = first.result.files[0];
  const later = await submit("later",2);
  assert.equal(later.result.files[0].version,2);
  await host.close();
  host = open();
  const receipt = async (id) => send("lookup",{id, fileReceipt:true});
  assert.equal((await send("lookup",{id:first.id})).file,undefined,"Other operation callers retain the original receipt shape");
  const seen = await receipt(first.id);
  assert.equal(seen.state,"received");
  assert.deepEqual(seen.file,{operation:"upload", id:initial.id});
  assert.equal((await receipt(later.id)).file.id,later.result.files[0].id);
  for (const hidden of [initial.name,initial.sha256,first.request.data])
    assert.equal(JSON.stringify(seen).includes(hidden),false);
  assert.equal((await receipt(randomUUID())).state,"unknown");
  await assert.rejects(send("upload",{...first.request, data:later.request.data}), /used/);
  assert.equal((await send("status")).files.length,2);
  const stale=await send("reserveOperation",{operation:"upload"});
  await assert.rejects(send("upload",{...first.request,id:stale.id}),/changed/);
  assert.equal((await receipt(stale.id)).state,"rejected");
  assert.equal((await receipt(stale.id)).file,undefined);
  await send("deleteFile",{id:randomUUID(),file:initial.id,sha256:initial.sha256,confirmed:true});
  assert.equal((await receipt(first.id)).file.id,initial.id);
  assert.equal((await send("status")).files.length,1);
});
