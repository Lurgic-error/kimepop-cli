const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { service } = require("./fixtures/workflow-service.cjs");
const { pathToFileURL } = require("node:url");
for (const runtime of ["node", "go"])
  test(runtime + " native storage and scoped application queries", async (t) => {
    const { request, root, env } = await service(t, runtime, (m) => {
      m.statuses = [];
      m.fields = [m.fields[0], m.fields[2]];
      m.behavior = { storage: "relational", recordScope: "creator" };
    });
    for (const [user, quantity] of [
      ["maker", 10],
      ["peer", 50],
      ["maker", 2],
    ]) {
      const res = await request(user, "POST", "", { quantity, evidence: "Day" });
      assert.equal(res.code, 201);
    }
    const permitted = await request("maker", "GET");
    assert.equal(permitted.code, 200);
    assert.equal(permitted.data.length, 2);
    assert.equal((await request("reader", "GET", "", undefined, [])).code, 403);
    const db = require("better-sqlite3")(env.DATABASE_URL, { readonly: true });
    try {
      assert.equal(db.prepare("select sum(quantity) as n from kp_native_claim").get().n, 62);
      assert.deepEqual(db.pragma("foreign_key_check"), []);
    } finally {
      db.close();
    }
    const { query } = await import(
      pathToFileURL(
        runtime === "node"
          ? path.join(root, "src/core/utils/query.mjs")
          : require.resolve("../templates/core/utils/query.mjs"),
      )
    );
    assert.deepEqual(
      query(permitted.data, ["evidence", "quantity"])
        .groupBy("evidence")
        .aggregate({ sum: ["sum", "quantity"] })
        .list(),
      [{ evidence: "Day", sum: 12 }],
    );
    if (runtime === "node") {
      const core = require(path.join(root, "src/core"));
      assert.equal(core.locale("sw", "TZ", "UTC").text("field.name"), "Jina");
      const sql = require(path.join(root, "src/core/db/sql"));
      await sql.connect({ driver: "sqlite", uri: env.DATABASE_URL });
      try {
        await core.jobs.install();
        let ran = 0;
        const queue = core.jobs.workers({
          tenant: "test",
          handlers: {
            rebuild: async () => {
              ran++;
            },
          },
        });
        await queue.schedule({ id: "sample", kind: "rebuild", at: Date.now() });
        await queue.runOnce();
        assert.equal(ran, 1);
      } finally {
        await sql.disconnect();
      }
    }
  });

for (const runtime of ["node", "go"])
  test(runtime + " preserves reviewed client labels across generation and upgrade", async (t) => {
    const fs = require("node:fs");
    const { execFileSync } = require("node:child_process");
    const { root, env, run, request, server, design } = await service(t, runtime);
    assert.equal((await request("reader", "GET")).code, 200);
    await server.stop();
    const file = path.join(root, "client-labels.json");
    const data = JSON.stringify({
      en: { "claim.title": "Claim for {{.name}}", "claim.send": "Submit" },
      sw: { "claim.title": "Dai la {{.name}}", "claim.send": "Wasilisha" },
    });
    fs.writeFileSync(file, data);
    if (runtime === "go") {
      run("extension", "install", "locale");
      fs.writeFileSync(path.join(root, "client_labels_test.go"), `package main

import (
    "encoding/json"
    "os"
    "testing"
    "kimepop.local/review/internal/addons/locale"
)

func TestClientLabels(t *testing.T) {
    raw, err := os.ReadFile("client-labels.json")
    var labels map[string]map[string]string
    if err != nil || json.Unmarshal(raw, &labels) != nil { t.Fatal("missing labels") }
    base, err := locale.Load("sw", "TZ", "Africa/Dar_es_Salaam", 7)
    if err != nil { t.Fatal(err) }
    pack, err := base.WithCatalogue(labels)
    if err != nil { t.Fatal(err) }
    result, err := pack.Labels([]string{"claim.title", "field.name"}, map[string]string{"name":"Ali"})
    if err != nil || len(result) != 2 || result["claim.title"] != "Dai la Ali" || result["field.name"] != "Jina" { t.Fatal(result, err) }
}
`);
    }
    const check = () => {
      assert.equal(fs.readFileSync(file, "utf8"), data);
      const options = { cwd: root, env, stdio: "pipe", timeout: 90000 };
      if (runtime === "go") execFileSync("go", ["test", "-count=1", ".", "./internal/addons/locale"], options);
      else execFileSync(process.execPath, ["-e", `
        const pack = require("./src/core").locale("sw", "TZ", "Africa/Dar_es_Salaam")
          .withCatalogue(require("./client-labels.json"));
        require("node:assert/strict").deepEqual(pack.labels(["claim.title", "field.name"], { name: "Ali" }),
          { "claim.title": "Dai la Ali", "field.name": "Jina" });
      `], options);
    };
    check();
    run("upgrade", "--dry-run");
    run("upgrade", "--allow-dirty");
    run("generate");
    check();
    await server.start(design, "test", new AbortController().signal, []);
    assert.equal((await request("reader", "GET")).code, 200);
  });
