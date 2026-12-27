const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { privateHome } = require("./source-history.cjs");

function fixture(t, existing = false) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-import-")));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  privateHome(t, parent);
  const target = path.join(parent, "warehouse"),
    source = path.join(parent, "catalogue"),
    copies = path.join(parent, "out");
  fs.mkdirSync(copies);
  const cli = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
  assert.ok(cli, "Use a matching, locally built Go launcher");
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(process.env, parent);
  env.GOPROXY = "off";
  function run(go, ...args) {
    const { status } = spawnSync(
      go ? cli : process.execPath,
      go ? args : [require.resolve("../../bin/cli"), ...args],
      {
        env,
        cwd: args[0] === "new" ? parent : go ? target : source,
        timeout: 60000,
      },
    );
    assert.equal(status, 0, "Run " + args[0]);
  }
  run(true, "new", "warehouse", "--db", "sqlite");
  if (existing) {
    run(true, "m", "resident", "-f", "address:string!");
    fs.writeFileSync(path.join(target, "manual.txt"), "unchanged");
  }
  run(false, "new", "catalogue", "--db", "sqlite");
  run(false, "m", "product", "-f", "name:string!,quantity:integer,summary:text", "--statuses", "draft,active");
  run(false, "add-sub-module", "product", "note", "-f", "body:string!");
  const marker = "Hidden" + randomUUID().replaceAll("-", "");
  const spec = path.join(source, "src/modules/product/product.spec.js");
  fs.writeFileSync(spec, fs.readFileSync(spec, "utf8").replace("Example name", marker));
  fs.writeFileSync(path.join(source, ".env"), "PRIVATE_VALUE=" + marker + "\n");
  const digest = (folder) => {
    const hash = createHash("sha256");
    for (const rel of fs.readdirSync(folder, { recursive: true }).sort()) {
      const file = path.join(folder, rel);
      if (fs.lstatSync(file).isFile()) hash.update(rel).update(fs.readFileSync(file));
    }
    return hash.digest("hex");
  };
  let pick = source,
    selected = 0,
    dest = copies;
  async function launch(pin = false) {
    const host = await require("../../gui/server")({
      port: 0,
      ...(pin ? { project: target } : {}),
      chooseFolder: async () => (selected++ ? pick : target),
      chooseCopyParent: async () => dest,
    });
    t.after(() => new Promise((resolve) => host.close(resolve)));
    const origin = "http://127.0.0.1:" + host.address().port;
    let session = "";
    async function post(route, data = {}, expected = 200) {
      const response = await fetch(origin + route, {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          "x-kimepop-session": session,
          connection: "close",
        },
        body: JSON.stringify(data),
      });
      const text = await response.text();
      assert.ok(!text.includes(marker) && !text.includes(source), "Private data omitted from " + route);
      assert.equal(response.status, expected, route + " returned " + response.status);
      return expected === 200 ? JSON.parse(text) : text;
    }
    async function open() {
      selected = 0;
      session = (await post("/choose")).session;
      return post("/project");
    }
    return { origin, post, open };
  }
  return {
    parent,
    source,
    target,
    copies,
    spec,
    marker,
    run,
    launch,
    digest,
    env,
    selected: () => selected,
    pick: (v) => (pick = v),
    dest: (v) => (dest = v),
  };
}
module.exports = { fixture };
