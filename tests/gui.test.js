const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const stepTimeout = 60_000;
const design = {
  name: "inventory-api", runtime: "node", database: "mongodb", enterprise: false,
  modules: [
    { name: "category", domain: "", fields: "name:string!", options:{ name:{ minLength:3 } }, statuses: "" },
    { name: "item", domain: "stock", fields: "code:string!,tags:string[],kind:enum(A,B),category:ref(category)", statuses: "draft,active,archived" }
  ],
};
const archives = process.env.KIMEPOP_GUI_TEST_GO ? 3 : 2; // Standalone IAM, Node and optional Go.
for (const host of ["node", ...(process.env.KIMEPOP_GUI_TEST_GO ? ["go"] : [])]) {
  test(host + " gui serves the editor and returns isolated projects", { timeout: archives * stepTimeout }, async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "gui-test-"));
    const cli = path.resolve(__dirname, "../bin/cli.js");
    const server = spawn(host === "go" ? process.env.KIMEPOP_GUI_TEST_GO : process.execPath,
      [...(host === "go" ? ["gui", "--designer"] : [cli, "gui"]), "--port", "0"],
      {
        cwd,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, KIMEPOP_NODE_CLI: cli, KIMEPOP_GO: process.env.KIMEPOP_GUI_TEST_GO || "" },
      });
    t.after(() => {
      server.kill();
      fs.rmSync(cwd, { recursive: true, force: true });
    });

    const deadline = () => AbortSignal.any([t.signal, AbortSignal.timeout(stepTimeout)]);
    const base = await editorAddress(server, deadline());
    const page = await fetch(base, { signal: deadline() });
    assert.match(await page.text(), /Kimepop/);
    assert.ok(page.headers.get("content-security-policy"));
    const send = (body, origin = base) => fetch(base + "/generate", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify(body), signal: deadline()
    });
    assert.equal((await send(design, "https://elsewhere.example")).status, 403);
    assert.equal((await send(design, "")).status, 403);
    const multi = await send({...design,iam:"standalone"});
    assert.equal(multi.status,200);
    const files=require("fflate").unzipSync(new Uint8Array(await multi.arrayBuffer()));
    const catalog=JSON.parse(Buffer.from(files["inventory-api/services/identity/.kimepop/consumer-permissions.json"]));
    assert.ok(catalog.includes("category:read"));
    for (const invalid of [
      { name: "../escape" }, { runtime: "shell" }, { database: "oracle" },
      { modules: [{ ...design.modules[0], fields: "x:string';" }] },
      { modules: [{ ...design.modules[0], name: "../item" }] },
      { modules: [design.modules[0], design.modules[0]] },
    ]) assert.equal((await send({ ...design, ...invalid })).status, 400);
    const responses = await Promise.all([send(design), send(design)]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
    const { unzipSync, strFromU8 } = require("fflate");
    const unzip = async response => {
      assert.equal(response.headers.get("content-type"), "application/zip");
      const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
      assert.ok(Object.keys(files).every(f => f.startsWith("inventory-api/") && !f.includes("..")));
      return Object.fromEntries(Object.entries(files).map(([p, bytes]) => [p, strFromU8(bytes)]));
    };
    const node = await unzip(responses.find(r => r.ok));
    assert.match(node["inventory-api/src/modules/item/item.spec.js"], /archived/);
    assert.match(node["inventory-api/src/modules/category/category.spec.js"], /"minLength": 3/);
    assert.ok(node["inventory-api/package.json"]);
    if (process.env.KIMEPOP_GUI_TEST_GO) {
      const go = await unzip(await send({ ...design, runtime: "go", database: "sqlite" }));
      assert.match(go["inventory-api/kimepop.json"], /sqlite/);
      assert.match(go["inventory-api/internal/modules/category/category.spec.json"], /"minLength": 3/);
      assert.ok(go["inventory-api/go.mod"]);
    }
    assert.deepEqual(fs.readdirSync(cwd), []);
  });
}

test("designer orders references, preserves options on a runtime switch and rejects unsafe input", async () => {
  const { starter, plan, commands, readDesign } = await import("../gui/web/design.mjs");
  const d = starter();
  d.modules[0].fields.push({ name: "group", type: "ref", arg: "category", required: true, array: true });
  const go = commands(plan(d));
  assert.equal(go[1][1], "category");
  assert.match(go[2].join(" "), /group:ref\(category\)\[\]!/);
  d.runtime = "node";
  assert.deepEqual(commands(plan(d))[0], ["create-project", "inventory-api", "--db", "mongodb"]);
  assert.equal(d.database, "postgres");
  assert.deepEqual(readDesign(JSON.stringify(d)), d);
  assert.throws(() => readDesign('{"version":42}'));
  d.modules[1].fields.push({ name: "products", type: "ref", arg: "product", required: false, array: true });
  assert.throws(() => plan(d), /Circular/);
  d.modules[1].fields.pop();
  d.modules[0].fields[0].name = "name; echo";
  assert.throws(() => plan(d), /field/i);
  d.modules[0].fields[0].name = "sku";
  assert.throws(() => plan(d), /duplicate/i);
  d.modules[0].fields[0].name = "name";
  d.modules[0].statuses = ["archived"];
  assert.throws(() => plan(d), /archived/);
});

async function editorAddress(server, signal) {
  const lines = require("node:readline").createInterface({ input: server.stdout, signal });
  server.once("error", () => lines.close());
  try {
    for await (const line of lines) {
      const address = line.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (address) return address[0];
    }
    throw Error(signal.aborted ? "GUI startup timed out" : "GUI stopped before serving the editor");
  } finally {
    lines.close();
    server.stdout.resume();
  }
}
