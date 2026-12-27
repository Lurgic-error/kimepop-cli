// Real managed Go or Node.js IAM + Go or Node.js resource server. The console holds the same
// ephemeral service secret for this pair only. No tokens are returned to this test.
const test = require("node:test"),
  assert = require("node:assert/strict");
const path = require("node:path"),
  fs = require("node:fs"),
  os = require("node:os");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const gui = require("../../gui/server");
const nodeIAM = process.env.KP_TEST_NODE_ACCOUNTS === "1";
const goConsumer = process.env.KP_GO_CONSUMER === "1";
const sqlIAM=nodeIAM && process.env.KP_ACCOUNT_SQL==="sqlite";
function oneTimeCode(encoded) {
  const bits = [...encoded]
    .map((ch) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(ch).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const bytes = crypto.createHmac("sha1", key).update(counter).digest();
  return String((bytes.readUInt32BE(bytes.at(-1) & 15) & 0x7fffffff) % 1000000).padStart(6, "0");
}
test(
  "a scoped " + (goConsumer ? "Go" : "Node") + " consumer uses a managed " + (nodeIAM ? "Node" : "Go") + " issuer with MFA and limited grants",
  { timeout: 240000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-linked-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const issuer = path.join(dir, "identity"),
      consumer = path.join(dir, "inventory");
    const secret = () => crypto.randomBytes(40).toString("hex");
    const password = secret(),
      reader = "member@example.test",
      owner = "owner@example.test";
    const config = {
      JWT_ISSUER: "urn:kimepop:east:issuer",
      JWT_AUDIENCE: "urn:kimepop:east:inventory",
      TENANT_ID: "east",
      SERVICE_PURPOSE: "catalog",
      JWT_SECRET: secret(),
      AUTH_MODE: "jwt",
    };
    for (const k of [
      ...Object.keys(config),
      "KIMEPOP_ACCOUNT_POLICY",
      "KIMEPOP_IAM_ORIGIN",
      "MONGO_URI",
      "DATABASE_URL",
    ])
      delete process.env[k];
    Object.assign(process.env, {
      KIMEPOP_GUI_HOME: path.join(dir, "private"),
      DB_DRIVER: "sqlite",
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
    });
    const db = (folder) => path.join(folder, "catalog.db");
    function run(cwd, cmd, ...args) {
      return execFileSync(cmd, args, {
        cwd,
        stdio: "pipe",
        env: { ...process.env, ...config, DATABASE_URL: db(cwd) },
      });
    }
    const go = (cwd, ...a) => run(cwd, process.env.KIMEPOP_GO || "kimepop-go", ...a);
    const node = (cwd, ...a) => run(cwd, process.execPath, require.resolve("../../bin/cli"), ...a);
    const app = goConsumer ? go : node;
    app(dir, "new", "inventory", "--db", "sqlite");
    app(consumer, "m", "product", "-f", "name:string!");
    if (goConsumer) {
      go(consumer, "migrate", "create", "base");
      go(consumer, "migrate", "apply");
    } else run(consumer, process.execPath, "src/db.js", "migrate");
    let mongoURI;
    if(sqlIAM){
      node(dir,"new","identity","--db","sqlite");
      node(issuer,"add-iam");
      run(issuer,process.execPath,"src/db.js","migrate");
    }else if (nodeIAM) {
      if (process.env.KIMEPOP_TEST_MONGO_URI) throw Error("Use a private test replica set.");
      const conn = await require("../integration/mongo").connect(t, { replicaSet: true });
      mongoURI = "mongodb://127.0.0.1:" + conn.port + "/" + conn.name + "?replicaSet=rs0";
      node(dir, "new", "identity", "--db", "mongodb");
      node(issuer, "add-iam");
    } else {
      go(dir, "new", "identity", "--db", "sqlite");
      go(issuer, "add-iam");
    }
    const grants = ["read", "create", "update", "archive", "restore", "delete"].map((k) => "product:" + k);
    const manifest = path.join(issuer, ".kimepop/consumer-permissions.json");
    fs.writeFileSync(manifest, JSON.stringify(grants));
    if (nodeIAM) node(issuer, "generate");
    else {
      go(issuer, "generate");
      go(issuer, "migrate", "create", "base");
      go(issuer, "migrate", "apply");
    }
    const writeConfig = (folder, edits = {}) => {
      const database = folder === issuer && nodeIAM && !sqlIAM ? { MONGO_URI: mongoURI } : { DATABASE_URL: db(folder) };
      const values = { ...config, ...database, ...edits };
      if (folder === issuer && !Object.hasOwn(edits, "KIMEPOP_ACCOUNT_POLICY")) values.KIMEPOP_ACCOUNT_POLICY = JSON.stringify({ mfaKey, sessionLimit: 8 });
      fs.writeFileSync(
        path.join(folder, ".env"),
        Object.entries(values)
          .map(([k, v]) => k + "='" + v + "'")
          .join("\n") + "\n",
        { mode: 0o600 },
      );
    };
    const mfaKey = crypto.randomBytes(32).toString("base64");
    writeConfig(issuer);
    writeConfig(consumer);
    const folders = [issuer, consumer, consumer];
    const host = await gui({ port: "0", chooseFolder: async () => folders.shift() });
    const browser = await chromium.launch();
    t.after(async () => {
      await browser.close();
      host.close();
    });
    const button = (page, n) => page.getByRole("button", { name: n, exact: true }).last();
    const click = (page, n) => button(page, n).click();
    const post = (page, action, body = {}, url = "admin") =>
      page.evaluate(
        async ({ action, body, url }) => {
          const headers = {
            "Content-Type": "application/json",
            "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
          };
          const request = (url, d) => fetch("/" + url, { method: "POST", headers, body: JSON.stringify(d) });
          const { revision } = await (await request("project", {})).json();
          const response = await request(url, {
            action,
            confirmed: true,
            id: crypto.randomUUID(),
            revision,
            ...body,
          });
          return response.ok ? response.json() : { error: response.status };
        },
        { action, body, url },
      );
    async function service(identity) {
      const p = await browser.newPage({ viewport: { width: 1440, height: 920 } });
      p.setDefaultTimeout(16000);
      await p.goto("http://127.0.0.1:" + host.address().port + "/");
      await click(p, "Open project");
      await click(p, "Choose folder…");
      await button(p, "Review changes").waitFor();
      if (identity) assert.equal((await post(p, "seed", { email: owner, password })).status, 201);
      await post(p, "start", {}, "operations");
      for (let i = 0; i < 180; i++) {
        if ((await post(p, "status", {}, "operations")).server.status === "Running") return p;
        await p.waitForTimeout(350);
      }
      throw Error("Failed to launch fixture.");
    }
    const auth = await service(true);
    const page = await service(false);
    try {
      const describe = () => post(page, "describe");
      const initial = await describe();
      assert.equal(initial.issuers.length, 1);
      const [identity] = initial.issuers;
      assert.equal(identity.runtime, nodeIAM ? "node" : "go");
      assert.equal(identity.account.totp, true);
      assert.ok(!JSON.stringify(initial).includes(mfaKey));
      assert.equal((await post(page, "link", { issuer: identity.address })).error, 422);
      for (const edits of [
        { JWT_SECRET: secret() },
        { TENANT_ID: "west" },
        { SERVICE_PURPOSE: "other" },
        { JWT_ISSUER: "other" },
        { JWT_AUDIENCE: "other" },
        { AUTH_MODE: "dev" },
        ...(nodeIAM && goConsumer ? [{ KIMEPOP_ACCOUNT_POLICY: "" }, { KIMEPOP_ACCOUNT_POLICY: "null" }] : []),
        nodeIAM && !sqlIAM ? { MONGO_URI: db(consumer) } : { DATABASE_URL: db(consumer) },
      ]) {
        writeConfig(issuer, edits);
        assert.equal((await describe()).issuers.length, 0, Object.keys(edits).join(","));
        assert.equal((await post(page, "link", { issuer: identity.id })).error, 422);
      }
      for (const edits of [{ JWT_AUDIENCE: "" }, { JWT_ISSUER: "" }]) {
        writeConfig(issuer, edits);
        writeConfig(consumer, edits);
        assert.equal((await describe()).issuers.length, 0);
      }
      writeConfig(issuer);
      writeConfig(consumer);
      fs.writeFileSync(manifest, JSON.stringify(["product:read"]));
      assert.equal((await describe()).issuers.length, 0);
      fs.writeFileSync(manifest, JSON.stringify(grants));
      assert.equal((await post(auth, "login", { email: owner, password })).status, 200);
      const call = (p, route, body) => post(p, "call", { route, body });
      assert.equal(
        (await call(auth, "POST /api/v1/roles", { name: "reader", permissions: ["product:read"] })).status,
        201,
      );
      assert.equal(
        (
          await call(auth, "POST /api/v1/users", {
            email: reader,
            fullName: "Limited Reader",
            password,
            roles: ["reader"],
          })
        ).status,
        201,
      );
      await click(page, "Console");
      await page.locator('[data-view="users"]').click();
      await click(page, "Connect IAM");
      assert.ok((await page.locator("dialog[open]").innerText()).includes(nodeIAM ? "Node.js" : "Go"));
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, (nodeIAM ? "node" : "go") + (goConsumer ? "-go-link.png" : "-node-link.png")) });
      await click(page, "Use IAM service");
      await button(page,"Disconnect IAM").waitFor();
      const another = await browser.newPage();
      await another.goto(new URL(page.url()).origin);
      await click(another, "Open project");
      await click(another, "Choose folder…");
      await button(another, "Review changes").waitFor();
      const separate=await post(another,"describe");
      assert.equal(separate.authenticated,false);
      assert.equal(separate.linked,false);
      assert.equal((await post(another,"unlink")).error,422,"only the linked console can disconnect");
      assert.equal((await post(another,"link",{issuer:identity.id})).error,422);
      await click(another,"Console");
      await another.locator('[data-view="users"]').click();
      await another.getByText(/Another open console manages this service/).waitFor();
      assert.equal(await button(another,"Connect IAM").count(),0);
      await another.close();
      assert.equal((await describe()).linked,true);
      const fill = (n, v) =>
        page
          .locator("dialog[open]")
          .getByLabel(n, { exact: true })
          .last()
          .evaluate((i, v) => {
            i.value = v;
            i.dispatchEvent(new Event("input", { bubbles: true }));
          }, v);
      async function login(code) {
        await click(page, "Sign in");
        await fill("Email", reader);
        await fill("Password", password);
        if (code) await fill("Authenticator or recovery code", code);
        await click(page, "Sign in");
        await button(page, "My account").waitFor();
      }
      await login();
      await click(page, "My account");
      await click(page, "Set up authenticator");
      await fill("Current password", password);
      await click(page, "Get setup key");
      const setup = await page.getByLabel("Authenticator key", { exact: true }).innerText();
      await fill("Six-digit code", oneTimeCode(setup));
      await click(page, "Review enrollment");
      await click(page, "Enable authenticator");
      await page.getByRole("list", { name: "Recovery codes" }).waitFor();
      const codes = await page.getByRole("list", { name: "Recovery codes" }).locator("li").allTextContents();
      assert.equal(codes.length, 10);
      await page.getByLabel("I saved the recovery codes").press("Space");
      await click(page, "Finish");
      await button(page, "Sign in").waitFor();
      assert.equal((await post(page, "login", { email: reader, password })).status, 401);
      await login(codes[0]);
      const list = "GET /api/v1/products",
        write = "POST /api/v1/products";
      assert.equal((await call(page, list)).status, 200);
      assert.equal((await call(page, write, { name: "denied" })).status, 403);
      assert.equal((await post(page, "refresh")).status, 200);
      assert.equal((await call(page, list)).status, 200);
      assert.equal((await post(page, "logout")).status, 200);
      assert.equal((await post(page, "login", { email: reader, password, code: codes[0] })).status, 401);
      assert.equal((await post(page, "login", { email: owner, password })).status, 200);
      assert.equal((await call(page, write, { name: "authorized" })).status, 201);
      const stored = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]));
      assert.ok(![password, config.JWT_SECRET, mfaKey, setup, ...codes].some((key) => stored.includes(key)));
      writeConfig(issuer, { TENANT_ID: "west" });
      const changed = await describe();
      assert.equal(changed.authenticated, false);
      assert.equal(changed.linked, false);
      assert.equal((await call(page, list)).status, 401);
    } finally {
      await post(page, "stop", {}, "operations");
      await post(auth, "stop", {}, "operations");
    }
  },
);
