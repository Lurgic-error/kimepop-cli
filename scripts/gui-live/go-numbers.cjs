// Runs only in the runner's disposable directory, with a distinct DB per project.
// Raw CLI output, request bodies, approval digests and connection details stay private.
const { cfg, db, port } = require("./env.cjs"),
  ready = require("./ready.cjs"),
  cp = require("node:child_process"),
  fs = require("node:fs"),
  { randomBytes } = require("node:crypto");
const { R, E, KIMEPOP_GO, KP_LIVE_FIXTURE } = process.env,
  engine = process.argv[2];
if (
  KP_LIVE_FIXTURE !== "1" ||
  process.cwd() !== __dirname ||
  !/^kpguide[0-9a-f]{8}$/.test(cfg.tag) ||
  !["mysql", "postgres", "mongodb"].includes(engine)
)
  throw Error("Use scripts/verify-gui-live.sh --go-numbers");

const name = "kpnum" + randomBytes(6).toString("hex"),
  dir = __dirname + "/" + name,
  root = dir + "/ledger",
  checks = [];
let api,
  origin,
  stage = "fixture";
function check(ok, test, observed) {
  checks.push({ stage, test, ok: !!ok, observed });
  if (!ok) throw Error(test);
}
function exec(cwd, cmd, args, reject, env = process.env) {
  const r = cp.spawnSync(cmd, args, { cwd, env, encoding: "utf8", timeout: 120000 });
  const label = cmd === "go" ? "build" : args[0] + (args[0] === "migrate" ? " " + args[1] : "");
  const observed = /requires encryption or numbering support/.test(r.stderr)
    ? "unsupported sequence field"
    : r.status;
  if (reject) check(r.status > 0 && reject.test(r.stderr), label + " rejects unsafe operation", observed);
  else check(r.status === 0, label, observed);
  return r.stdout;
}
const cli = (...args) => exec(root, KIMEPOP_GO, args);
function configure(module, edit) {
  const path = root + "/internal/modules/" + module + "/" + module + ".spec.json",
    spec = JSON.parse(fs.readFileSync(path));
  edit(spec.fields);
  fs.writeFileSync(path, JSON.stringify(spec, null, 2) + "\n");
  cli("generate");
}
async function start(build = true) {
  if (build) exec(root, "go", ["build", "-o", dir + "/api", "."]);
  const p = await port();
  origin = "http://127.0.0.1:" + p;
  api = cp.spawn(dir + "/api", [], {
    cwd: root,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(p) },
    stdio: "ignore",
  });
  await ready(api, p);
}
async function stop() {
  if (api && api.exitCode === null && api.signalCode === null) {
    const closed = new Promise((resolve) => api.once("exit", resolve));
    api.kill();
    const timer = setTimeout(() => api.kill("SIGKILL"), 6000);
    await closed;
    clearTimeout(timer);
  }
}
async function call(method, path, status, data) {
  const result = await fetch(origin + "/api/v1/" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(15000),
  });
  check(result.status === status, method + " " + path.split("/")[0] + " expects " + status, result.status);
  return (await result.json()).data;
}
const ticket = (name, status = 201) => call("POST", "tickets", status, { name });
const state = (row) => row.metadata?.numberStates?.serial;
function ticketNumber(row, n, want) {
  const at = new Date(row.createdAt),
    year = at.getUTCFullYear() - (at.getUTCMonth() < 6 ? 1 : 0);
  check(
    row.serial === "T-" + year + "-" + String(n).padStart(3, "0") && state(row) === want,
    "fiscal serial " + n + " is " + want,
  );
}
async function lifecycle() {
  const first = await ticket("first");
  const path = "tickets/" + first.ticketId;
  ticketNumber(first, 7, "reserved");
  await call("DELETE", path, 422, { reason: "remove" });
  ticketNumber(
    await call("PATCH", path + "/status", 200, { status: "approved", reason: "checked" }),
    7,
    "issued",
  );
  await call("PATCH", path + "/status", 422, { status: "cancelled" });
  ticketNumber(
    await call("PATCH", path + "/status", 200, { status: "cancelled", reason: "withdrawn" }),
    7,
    "void",
  );
  await call("PATCH", path + "/status", 422, { status: "approved" });
  stage = "rollback";
  // A uniqueness conflict occurs during persistence, after allocating a serial.
  await ticket("first", 409);
  // The first item and both allocations must also roll back as one transaction.
  await call("POST", "tickets/bulk", 409, { items: [{ name: "second" }, { name: "first" }] });
  ticketNumber(await ticket("second"), 8, "reserved");
  stage = "concurrent writers";
  const pair = await Promise.all([ticket("third"), ticket("fourth")]);
  pair.sort((a, b) => a.serial.localeCompare(b.serial));
  pair.forEach((row, i) => ticketNumber(row, i + 9, "reserved"));
  return path;
}
async function history() {
  const rows = [];
  for (const [status, expected] of [
    ["draft", "reserved"],
    ["approved", "issued"],
    ["cancelled", "void"],
  ]) {
    let row = await call("POST", "vouchers", 201, { name: status });
    const id = row.voucherId;
    if (status !== "draft")
      row = await call("PATCH", "vouchers/" + id + "/status", 200, { status, reason: "legacy" });
    check(id && row.serial === String(rows.length + 1) && !state(row), "untracked " + status);
    rows.push({ id, status, serial: row.serial, expected });
  }
  return rows;
}
const target = "voucher.serial",
  review = ["backfill-numbers", target, "--json"];
const preview = () => JSON.parse(cli(...review));
const rejectApproval = (digest, reject, env) =>
  exec(root, KIMEPOP_GO, [...review, "--approve", digest], reject, env);
function inspect(plan, rows) {
  check(
    plan.target === target &&
      plan.changes === rows.length &&
      plan.skipped === 0 &&
      !plan.issues.length &&
      plan.rows.length === rows.length,
    "all historical numbers ready",
  );
  for (const { id, status, serial, expected } of rows) {
    const row = plan.rows.find((r) => r.id === id);
    check(
      row?.status === status &&
        row.reference === serial &&
        row.state === expected &&
        row.action === "Register",
      "register " + status + " as " + expected,
    );
  }
}
function backup() {
  const dump =
    engine === "mongodb"
      ? ["mongodump", "--host", "127.0.0.1", "--port", String(cfg.mongo), "--db", name, "--archive"]
      : engine === "postgres"
        ? ["docker", "exec", cfg.tag + "pg", "pg_dump", "-U", "kp", "-Fc", name]
        : [
            "docker",
            "exec",
            cfg.tag + "my",
            "sh",
            "-c",
            'export MYSQL_PWD=$MYSQL_ROOT_PASSWORD; exec mysqldump -u root --single-transaction "$1"',
            "run",
            name,
          ];
  const result = cp.spawnSync(dump[0], dump.slice(1), { timeout: 30000, maxBuffer: 16 << 20 });
  check(result.status === 0 && result.stdout.length > 0, "snapshot before backfill");
  fs.writeFileSync(dir + "/backup", result.stdout, { mode: 0o600, flag: "wx" });
}
async function applyInEditor(rows) {
  stage = "GUI open";
  const server = await require(R + "/gui/server")({ port: "0", chooseFolder: async () => root });
  let browser;
  try {
    browser = await require("playwright").chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(15000);
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await button("Open project").click();
    await button("Choose folder…").click();
    await button("Review changes").waitFor();
    stage = "GUI preview";
    await button("Project tools").click();
    await button("Backfill numbers").click();
    const field = page.locator("dialog .picker").first();
    if (!(await field.innerText()).includes(target)) {
      await field.click();
      await page.getByRole("option", { name: target, exact: true }).click();
    }
    const review = page.waitForResponse((r) => r.url().endsWith("/numbers/preview"));
    await button("Preview backfill").click();
    const plan = await (await review).json();
    inspect(plan, rows);
    check(plan.id && !plan.approval, "GUI keeps approval digest private");
    const table = page.getByRole("table", { name: "Number register" });
    await table.waitFor();
    for (const { id, expected } of rows) {
      const row = table.getByRole("row").filter({ hasText: id });
      check((await row.innerText()).includes(expected), "GUI shows " + expected + " on the right record");
    }
    stage = "GUI safeguards";
    if (engine === "postgres") {
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    }
    if (engine === "mongodb") {
      await page.setViewportSize({ width: 320, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
    }
    const apply = button("Apply backfill");
    check(await apply.isDisabled(), "requires operator and backup");
    await page.getByLabel("Operator ID").fill("fixture-operator");
    check(await apply.isDisabled(), "operator alone cannot apply");
    await page.getByRole("checkbox", { name: /backup/ }).press("Space");
    check(await apply.isEnabled(), "operator and backup unlock apply");
    await apply.scrollIntoViewIfNeeded();
    await page.screenshot({ path: E + "/go-numbers-" + engine + "-review.png", animations: "disabled" });
    stage = "GUI recovery";
    // Deliver the real request exactly once but drop the response. Recovery
    // must inspect the existing receipt, never resend the write.
    let writes = 0,
      committed = false;
    await page.route("**/numbers/apply", async (route) => {
      writes++;
      const real = await route.fetch();
      committed = real.ok();
      await route.abort("failed");
    });
    await apply.click();
    const lookup = page.waitForResponse((r) => r.url().endsWith("/numbers/status"));
    await button("Check status").click();
    const receipt = await (await lookup).json();
    check(
      committed && receipt.id === plan.id && receipt.status === "complete" && receipt.applied === rows.length,
      "receipt confirms original attempt",
    );
    await page.getByText("3 records updated · 0 unchanged", { exact: true }).waitFor();
    check(writes === 1, "lost reply did not trigger another write", writes);
    await button("Done").click();
  } finally {
    await browser?.close();
    server.close();
  }
}
async function backfill(rows) {
  stage = "enable tracking";
  configure("voucher", (fields) =>
    Object.assign(fields.serial.numbering, { gapless: true, reserveUntil: "approved", voidOn: "cancelled" }),
  );
  if (engine === "postgres") {
    cli("migrate", "create", "tracking");
    exec(root, KIMEPOP_GO, ["migrate", "apply"], /backfill/i);
  }
  stage = "CLI review";
  const before = preview();
  inspect(before, rows);
  check(before.applied === 0 && /^[a-f0-9]{64}$/.test(before.approval), "preview yields approval only");
  rejectApproval(before.approval, /KIMEPOP_MIGRATION_ACTOR/, { ...process.env, KIMEPOP_MIGRATION_ACTOR: "" });
  rejectApproval("0".repeat(64), /changed since review/);
  check(preview().approval === before.approval, "rejected operations have no effect");
  stage = "stale preview";
  // Simulate a writer on the previous binary between review and approval.
  await start(false);
  await call("PATCH", "vouchers/" + rows[0].id, 200, { name: "revised" });
  await stop();
  rejectApproval(before.approval, /changed since review/);
  const current = preview();
  inspect(current, rows);
  check(current.approval !== before.approval, "fresh review reflects live revision");
  backup();
  await applyInEditor(rows);
  stage = "idempotence";
  rejectApproval(current.approval, /changed since review/);
  const repeated = preview();
  check(
    !repeated.approval &&
      !repeated.issues.length &&
      repeated.changes === 0 &&
      repeated.skipped === rows.length,
    "no duplicate registrations",
  );
  cli("migrate", "apply");
  cli("migrate", "verify");
}
async function run() {
  fs.mkdirSync(dir);
  Object.assign(process.env, db("go", engine, name, true));
  exec(dir, KIMEPOP_GO, ["new", "ledger", "--db", engine]);
  stage = "sequence modules";
  for (const [module, type] of [
    ["ticket", "sequence(gapless,reserveUntil:approved,voidOn:cancelled)"],
    ["voucher", "sequence"],
  ])
    cli("m", module, "-f", "name:string!,serial:" + type, "--statuses", "draft,approved,cancelled");
  configure("ticket", (fields) => {
    fields.name.unique = true;
    Object.assign(fields.serial.numbering, {
      format: "T-{fiscalYear}-{number}",
      start: 7,
      width: 3,
      fiscalMonth: 7,
    });
  });
  stage = "baseline";
  if (engine === "postgres") cli("migrate", "create", "baseline");
  cli("migrate", "apply");
  cli("migrate", "verify");
  await start();
  stage = "reservations";
  const first = await lifecycle();
  stage = "historical rows";
  const rows = await history();
  await stop();
  await backfill(rows);
  stage = "reopen";
  await start();
  for (const { id, serial, expected } of rows) {
    const row = await call("GET", "vouchers/" + id, 200);
    check(row.serial === serial && state(row) === expected, "retained original " + expected + " serial");
  }
  const next = await call("POST", "vouchers", 201, { name: "new" });
  check(next.serial === "4" && state(next) === "reserved", "next voucher follows all historical numbers");
  ticketNumber(await call("GET", first, 200), 7, "void");
  ticketNumber(await ticket("last"), 11, "reserved");
}
run()
  .catch(() => {
    process.exitCode = 1;
  })
  .finally(async () => {
    await stop();
    const ok = !process.exitCode;
    fs.writeFileSync(
      E + "/go-numbers-" + engine + ".json",
      JSON.stringify({ engine, ok, stage, checks }, null, 2) + "\n",
    );
    console.log("Go numbers", engine, ok ? "PASS" : "FAIL", stage, ok ? checks.length : checks.at(-1));
  });
