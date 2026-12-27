const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const managedService = require("../fixtures/managed-service.cjs");
const gui = require("../../gui/server");

// Emulate an authenticator enrolling a new synthetic account on this fixture.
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

module.exports = async function fixture(t, nodeIAM, work, prior, withTicket = false) {
  const before = process.env;
  process.env = { ...before };
  t.after(() => {
    process.env = before;
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-managed-iam-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mongo = nodeIAM ? await require("../integration/account-fixture.cjs")(t, { policy: false }) : null;
  const root = mongo?.root || path.join(dir, "identity");
  const network = !nodeIAM && process.env.KP_TEST_GO_MFA_DRIVER;
  if (network) {
    if (
      process.env.KP_LIVE_FIXTURE !== "1" ||
      process.env.KP_GO_DOC_MFA !== "1" ||
      network !== process.env.DB_DRIVER ||
      !fs.existsSync("setup.json")
    )
      throw Error("Use the isolated MFA fixture.");
    const cfg = JSON.parse(fs.readFileSync("setup.json", "utf8"));
    const address = process.env.DATABASE_URL || "";
    const safe =
      network === "mysql"
        ? address.startsWith("kp:" + cfg.my + "@tcp(127.0.0.1:" + cfg.myPort + ")/") &&
          /\/kpi[0-9a-f]{10}\?parseTime=true$/.test(address)
        : network === "postgres"
          ? address.startsWith("postgres://kp:" + cfg.pg + "@127.0.0.1:" + cfg.pgPort + "/") &&
            /\/kpi[0-9a-f]{10}\?sslmode=disable$/.test(address)
          : network === "mongodb" &&
            /^mongodb:\/\/kpi[0-9a-f]{10}:[0-9a-f]{52}@127\.0\.0\.1:/.test(address) &&
            new URL(address).port === String(cfg.mongo) &&
            /\/kpi[0-9a-f]{10}\?replicaSet=kpTest$/.test(address);
    if (!/^kpguide[0-9a-f]{8}$/.test(cfg.tag) || !safe) throw Error("Check fixture scope.");
  }
  const password = crypto.randomBytes(20).toString("hex");
  const mfaKey = crypto.randomBytes(32).toString("base64");
  const email = "owner@example.test";
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(dir, "state"),
    AUTH_MODE: "jwt",
    JWT_SECRET: crypto.randomBytes(40).toString("hex"),
    KIMEPOP_ACCOUNT_POLICY: JSON.stringify({
      mfaKey,
      sessionLimit: 4,
      idleMinutes: 10,
      passkeyOrigin: "https://login.example.test",
    }),
    DB_DRIVER: nodeIAM ? process.env.KP_ACCOUNT_SQL || "mongodb" : network || "sqlite",
    DATABASE_URL: nodeIAM
      ? process.env.KP_ACCOUNT_SQL
        ? process.env.DATABASE_URL
        : process.env.MONGO_URI
      : network
        ? process.env.DATABASE_URL
        : path.join(dir, "iam.db"),
    LOG_LEVEL: "silent",
  });
  if (!nodeIAM && process.env.KP_TEST_GO_MFA_DRIVER)
    assert.equal(process.env.DB_DRIVER, process.env.KP_TEST_GO_MFA_DRIVER);
  if (nodeIAM && !process.env.KP_ACCOUNT_SQL) {
    // The private replica set starts without collections. Apply the same
    // baseline as Initialize database before inspecting the empty directory.
    mongo.cli(root, "migrate", "create", "baseline");
    mongo.cli(root, "migrate", "apply");
    mongo.cli(root, "migrate", "verify");
  }
  const run = (cwd, ...args) =>
    execFileSync(prior || process.env.KIMEPOP_GO || "kimepop-go", args, { cwd, stdio: "pipe" });
  if (!nodeIAM) {
    run(dir, "new", "identity", "--db", network || "sqlite");
    if (withTicket) {
      run(root, "m", "ticket", "--fields", "name:string!");
      const file = path.join(root, "internal/modules/ticket/ticket.spec.json");
      const spec = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(file, JSON.stringify({ ...spec, auditTrail: true }));
      run(root, "generate");
    }
    run(root, "add-iam");
    if (!network || network === "postgres") run(root, "migrate", "create", "base");
    run(root, "migrate", "apply");
    if (network) run(root, "migrate", "verify");
    if (prior) {
      const cli = process.env.KIMEPOP_GO || "kimepop-go";
      const upgrade = (...args) =>
        execFileSync(cli, ["upgrade", ...args], { cwd: root, stdio: "pipe", encoding: "utf8" });
      const docs = path.join(root, "README.md");
      fs.writeFileSync(docs, "Synthetic authored guidance.");
      const file = path.join(root, "internal/application/factor.go");
      const original = fs.readFileSync(file, "utf8");
      assert.ok(!original.includes("totp-replace"));
      assert.match(upgrade("--dry-run"), /factor.go/);
      assert.ok(fs.readFileSync(file, "utf8") === original);
      upgrade("--allow-dirty");
      assert.ok(fs.readFileSync(file, "utf8").includes("totp-replace"));
      assert.equal(fs.readFileSync(docs, "utf8"), "Synthetic authored guidance.");
      assert.equal(upgrade("--dry-run"), "");
    }
  }
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const enrollment = [];
  page.on("request", (req) => {
    if (!req.url().endsWith("/admin")) return;
    const { action, id } = req.postDataJSON();
    if (["totp-start", "totp-replace", "totp-confirm"].includes(action)) enrollment.push(id);
  });
  const errors = [];
  page.on("pageerror", () => errors.push("runtime error"));
  page.setDefaultTimeout(15000);
  const click = (n) => page.getByRole("button", { name: n, exact: true }).last().click();
  const fill = (n, v) =>
    page
      .locator("dialog[open]")
      .getByLabel(n, { exact: true })
      .last()
      .evaluate((el, v) => {
        el.value = v;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, v);
  const post = (resource, action, body = {}, target = page) =>
    target.evaluate(
      async ({ resource, action, body }) => {
        const headers = {
          "Content-Type": "application/json",
          "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
        };
        const request = (url, data) => fetch(url, { method: "POST", headers, body: JSON.stringify(data) });
        const { revision } = await (await request("/project", {})).json();
        const response = await request("/" + resource, {
          action,
          ...(resource === "database" && action === "setup"
            ? {}
            : { id: crypto.randomUUID(), confirmed: true }),
          revision,
          ...body,
        });
        return response.ok ? response.json() : { error: response.status };
      },
      { resource, action, body },
    );
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  await click("Open project");
  await click("Choose folder…");
  await page.getByRole("button", { name: "Review changes" }).waitFor();
  if (network) assert.equal((await post("project", "read")).design.database, network);
  async function checkSetup(accounts) {
    const state = await post("database", "setup");
    // Assert predicates only. A failing test must not print the response,
    // credentials, account identifiers or the private connection string.
    const data = JSON.stringify(state);
    for (const value of [email, password, mfaKey, process.env.JWT_SECRET, process.env.DATABASE_URL, root])
      assert.ok(value && !data.includes(value), "Setup status must omit private values.");
    assert.ok(state.database === "present" && state.iam === true, "Expected initialized IAM storage.");
    assert.ok(state.accounts === accounts, "Expected the IAM directory to be " + accounts + ".");
    assert.ok(state.auth === "jwt" && state.policy === "configured", "Expected configured sign-in.");
    assert.ok(state.server === "Stopped" && state.authenticated === false, "Setup must remain read-only.");
  }
  await checkSetup("empty");
  assert.equal((await post("admin", "seed", { email, password })).state, "complete");
  await checkSetup("present");
  await managedService(post, "start");
  let failure;
  try {
    await click("Console");
    await page.locator('[data-view="users"]').click();
    async function login(code) {
      await click("Sign in");
      await fill("Email", email);
      await fill("Password", password);
      if (code) await fill("Authenticator or recovery code", code);
      await click("Sign in");
      await page.getByRole("dialog", { name: "Sign in", exact: true }).waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "My account" }).waitFor();
    }
    await login();
    return await work({
      config: await post("admin", "describe"),
      password,
      mfaKey,
      email,
      page,
      post,
      login,
      oneTimeCode,
      fill,
      click,
      enrollment,
      errors,
    });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await managedService(post, "stop");
    } catch (error) {
      if (failure) throw new AggregateError([failure, error], "Account journey and server shutdown failed");
      throw error;
    }
  }
};
