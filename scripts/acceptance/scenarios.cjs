const { test } = require("node:test");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  assert = require("node:assert/strict");
test(
  "the same signed-off expectation detects a changed business condition",
  { timeout: 720000 },
  async (t) => {
    const { pilot } = await import("../../examples/regulatory/design.mjs");
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-rule-scenario-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const host = await require("../../gui/server")({ port: "0", chooseFolder: null });
    t.after(() => host.close());
    const browser = await require("playwright").chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(9000);
    const b = (name) => page.getByRole("button", { name, exact: true });
    const choose = (name) => page.getByRole("option", { name, exact: true }).click();
    const base = "http://127.0.0.1:" + host.address().port;
    await page.goto(base + "/?view=schema");
    await b("Save design").waitFor();
    await page.locator("#upload").setInputFiles({
      name: "pilot.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(pilot())),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    await page.waitForFunction(() => localStorage.getItem("kimepop.design.1")?.includes("casework"));
    await page.goto(base + "/?module=submission&view=permissions");
    await b("Edit record access").click();
    await page
      .getByLabel("Limit cases to their creator and assigned staff", { exact: true })
      .check({ timeout: 3000 });
    await b("Review access").click();
    await b("Apply access").click();
    await page.reload();
    await page.getByText("Creator and assigned staff", { exact: true }).first().waitFor();
    await page.goto(base + "/?module=submission&view=actions");
    await b("Edit action submit").click();
    const replay = page.getByLabel("Replay window in seconds", { exact: true });
    await replay.fill("86401");
    await b("Save action").click();
    await page
      .getByRole("alert")
      .filter({ hasText: /86,400/ })
      .waitFor();
    await replay.fill("600");
    await b("Save action").click();
    await b("Apply action").click();
    await page.reload();
    await page.getByText("Replay for 600 s", { exact: true }).waitFor();
    const fixture = pilot();
    for (const m of fixture.modules.slice(1)) {
      const owner = fixture.architecture.services.find((s) => s.name === m.service);
      await page.goto(base + "/?view=permissions&module=" + m.name + "&memberId=" + owner.id);
      await b("Edit record access").click();
      await b("Record access policy · Route permissions and authored checks").click({ timeout: 3000 });
      await choose("Shared register");
      await b("Review access").click();
      await b("Apply access").click();
      await page.reload();
      await page.getByText("Shared register", { exact: true }).first().waitFor();
    }
    await page.goto(base + "/?module=submission&view=endpoints");
    await b("Configure release").click();
    const control = (name) => page.getByLabel(name, { exact: true });
    await control("Grant length in minutes").fill("120");
    await control("Require a signed scan result").check();
    await control("Require signature verification").check();
    await control("Maximum file size in KiB").fill("7680");
    for (const type of ["CSV", "PDF", "PNG", "JPEG"]) await control(type).uncheck();
    await b("Review release").click();
    await b("Apply release").click();
    await page.goto(base + "/?module=submission&view=rules");
    const requests = [
      { command: "submit", actor: "anonymous", code: 401, status: "draft" },
      { command: "submit", actor: "unassigned", code: 403, status: "draft" },
      { command: "submit", actor: "creator", code: 200, status: "submitted" },
      { command: "complete", actor: "reviewer", code: 200, status: "complete" },
    ];
    await b("Edit scenario endorsed").click();
    await page.getByLabel("Fictional facts", { exact: true }).fill(
      JSON.stringify({
        reference: "TRIAL-1",
        category: "academic",
        proposal: "Study",
        endorsement: "Fictional",
        amount: "19.99",
        rate: "0.075",
      }),
    );
    for (const [i, step] of requests.entries()) {
      await b("Add HTTP request").click({ timeout: 3000 });
      for (const [key, value] of Object.entries(step)) {
        const label = { command: "Command", actor: "Actor", code: "HTTP result", status: "Stored status" }[
          key
        ];
        const picker = page.getByRole("button", { name: new RegExp("^" + label + " " + (i + 1) + " · ") });
        await picker.click();
        await choose(String(value));
      }
    }
    await b("Review scenario").click();
    await page.getByText("4 command requests · 1 create · temporary SQLite", { exact: true }).waitFor();
    await b("Save scenario").click();
    await page.reload();
    let original;
    for (const changed of [false, true]) {
      const dir = path.join(temp, changed ? "changed" : "original");
      fs.mkdirSync(dir);
      if (changed) {
        await b("Edit rule proof").click();
        await b("Field 2 · endorsement · string").click();
        await choose("signoff · string");
        await b("Comparison 2 · Equals").click();
        await choose("Is present");
        await b("Review rule").click();
        await b("Save rule").click();
        await page.reload();
      }
      await b("Run scenarios").click();
      await page
        .getByText("endorsed · Expected allow · Observed " + (changed ? "deny" : "allow"), { exact: true })
        .waitFor();
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, changed ? "rule-after.png" : "rule-before.png"),
        });
      const save = page.waitForEvent("download");
      await b("Save design").click();
      const file = path.join(dir, "design.json");
      await (await save).saveAs(file);
      const design = JSON.parse(fs.readFileSync(file));
      assert.equal(design.modules[0].behavior.recordScope, "assigned");
      assert.equal(design.modules[0].behavior.customActions.submit.replaySeconds, 600);
      assert.ok(design.modules.slice(1).every((m) => m.behavior.recordScope === "register"));
      assert.deepEqual(design.modules[0].behavior.release.document, {
        formats: ["txt"],
        maxKiB: 7680,
        scan: true,
        signature: true,
      });
      assert.deepEqual(design.modules[0].behavior.scenarios[1].requests, requests);
      if (!changed && process.env.KP_EVIDENCE)
        fs.copyFileSync(file, path.join(process.env.KP_EVIDENCE, "http-scenario.kimepop.json"));
      if (!changed) original = structuredClone(design);
      else {
        const rule = original.modules[0].behavior.workflowPolicy.rules[0];
        rule.condition.any[0].all[1].field = "signoff";
        assert.deepEqual(design.modules, original.modules);
        assert.deepEqual(design.architecture, original.architecture);
      }
      const opts = { cwd: dir, stdio: "pipe", timeout: 120000 };
      execFileSync(process.env.KIMEPOP_GO, ["build-design", "design.json", "-o", "source.zip"], opts);
      execFileSync("unzip", ["-q", "source.zip"], opts);
      const cwd = path.join(dir, "casework/services/casework");
      const clean = { ...opts, cwd, env: { PATH: process.env.PATH, HOME: os.homedir(), GOWORK: "off" } };
      const owned = path.join(cwd, "internal/modules/submission/http_scenarios_gen_test.go");
      const contract = JSON.parse(fs.readFileSync(path.join(cwd, "internal/modules/openapi.json")));
      const submit = Object.values(contract.paths).find((p) => p.patch?.summary === "submit")?.patch;
      assert.equal(submit?.["x-replay-seconds"], 600);
      for (const header of ["Idempotency-Key", "If-Match"])
        assert.ok(submit.parameters.some((p) => p.name === header && p.in === "header" && !p.required));
      assert.equal(submit.responses["200"].content["application/json"].schema.properties.data.$ref,
        "#/components/schemas/submission");
      for (const code of ["400", "401", "403", "404", "409", "412", "500"])
        assert.equal(submit.responses[code].content["application/json"].schema.properties.error.properties.code.type, "string");
      const generated = fs.readFileSync(owned);
      for (const owner of design.architecture.services) {
        execFileSync(process.env.KIMEPOP_GO, ["doctor", "--strict"], {
          ...clean,
          cwd: path.join(dir, "casework/services", owner.name),
        });
      }
      execFileSync(process.env.KIMEPOP_GO, ["generate"], clean);
      assert.deepEqual(fs.readFileSync(owned), generated);
      for (const args of [
        ["mod", "verify"],
        ["build", "./..."],
        ["vet", "./..."],
      ])
        execFileSync("go", args, clean);
      if (!changed) execFileSync("go", ["test", "-race", "-count=1", "./..."], clean);
      await exerciseCase(cwd, changed);
      const run = () =>
        execFileSync(
          "go",
          [
            "test",
            "-race",
            "-count=1",
            "-v",
            "-run",
            "TestBusinessScenarios|TestHTTPScenarios",
            "./internal/modules/submission",
          ],
          { ...opts, cwd, env: { PATH: process.env.PATH, HOME: os.homedir(), GOWORK: "off" } },
        ).toString();
      if (changed)
        assert.throws(run, (e) => {
          assert.equal(e.status, 1);
          const output = e.stdout.toString();
          assert.match(output, /PASS: TestBusinessScenarios\/missing/);
          assert.match(output, /FAIL: TestBusinessScenarios\/endorsed/);
          assert.match(output, /rule proof expected allow, allowed=false/);
          assert.match(output, /FAIL: TestHTTPScenarios\/endorsed/);
          assert.match(output, /complete expected HTTP 200, observed 422/);
          console.log("The endorsed rule and generated HTTP sequence caught the change.");
          return true;
        });
      else {
        const output = run();
        assert.match(output, /PASS: TestBusinessScenarios\/endorsed/);
        assert.match(output, /PASS: TestHTTPScenarios\/endorsed/);
      }
    }
  },
);

async function exerciseCase(cwd, changed) {
  const { spawn } = require("node:child_process"),
    { once } = require("node:events");
  const { randomBytes } = require("node:crypto"),
    jwt = require("jsonwebtoken");
  const s = require("node:net").createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const port = s.address().port;
  s.close();
  const env = {
    HOME: os.homedir(),
    PATH: process.env.PATH,
    GOWORK: "off",
    APP_ENV: "development",
    PORT: String(port),
    HOST: "127.0.0.1",
    JWT_SECRET: randomBytes(40).toString("hex"),
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(cwd, "case.db"),
  };
  execFileSync("go", ["build", "-mod=readonly", "-o", "case-api", "."], { cwd, env, timeout: 180000 });
  const child = spawn("./case-api", [], { cwd, env, stdio: "ignore" });
  const url = "http://127.0.0.1:" + port;
  try {
    for (let i = 0; i < 150; i++) {
      assert.equal(child.exitCode, null);
      try {
        if ((await fetch(url + "/health")).ok) break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    async function command(method, suffix, body, code, who = "applicant", grants = [], headers = {}) {
      const token = jwt.sign(
        { userId: who, permissions: ["submission:*", "workflow:human", ...grants] },
        env.JWT_SECRET,
        { expiresIn: "2m" },
      );
      const response = await fetch(url + "/api/v1/submissions" + suffix, {
        method,
        headers: { ...headers, Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, code, suffix.split("/").pop() + " returned " + response.status);
      return (await response.json()).data;
    }
    const record = await command(
      "POST",
      "",
      {
        reference: "TRIAL-1",
        category: "academic",
        proposal: "Study",
        endorsement: "Fictional",
        amount: "19.99",
        rate: "0.075",
      },
      201,
    );
    const key = "/" + record.submissionId;
    const send = (status, body = {}, id = "submission-1", extra = {}) =>
      command("PATCH", key + "/submit", body, status, "applicant", [], { "Idempotency-Key": id, ...extra });
    // Force the real database to reject a late write in this disposable service.
    // No generated file or service code is modified.
    const sqlite = (statement) =>
      execFileSync("sqlite3", ["-cmd", ".timeout 5000", env.DATABASE_URL, statement], { encoding: "utf8" }).trim();
    const counts = () =>
      sqlite("SELECT (SELECT count(*) FROM kp_receipts), (SELECT count(*) FROM kp_audit), (SELECT count(*) FROM kp_records WHERE module IN ('_kp_link_outbox','_kp_link_dead'))");
    const before = counts();
    const initial = await command("GET", key, undefined, 200);
    sqlite("CREATE TRIGGER reject_submit BEFORE INSERT ON kp_audit WHEN NEW.module='submission' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;");
    try {
      await send(500);
      assert.deepEqual(await command("GET", key, undefined, 200), initial);
      assert.equal(counts(), before);
    } finally {
      sqlite("DROP TRIGGER reject_submit");
    }
    console.log("Failed audit rolled back record, receipt and outbox. Retrying the original key.");
    const results = await Promise.all([send(200), send(200), send(200)]);
    assert.deepEqual(results[1], results[0]);
    assert.deepEqual(results[2], results[0]);
    assert.equal(results[0].status, "submitted");
    await send(409, { other: "different" });
    await send(412, {}, "submission-2", { "If-Match": '"outdated"' });
    const sqlCount = (query) =>
      Number(
        execFileSync("sqlite3", ["-readonly", "-cmd", ".timeout 5000", env.DATABASE_URL, query], {
          encoding: "utf8",
        }),
      );
    assert.equal(sqlCount("SELECT count(*) FROM kp_receipts"), 1);
    assert.equal(
      sqlCount(
        "SELECT count(*) FROM kp_audit WHERE module='submission' AND json_extract(event,'$.eventName')='SUBMISSION_REQUEST_SUBMIT'",
      ),
      1,
    );
    console.log(
      "Three concurrent submissions, one audit and one receipt. Reused key 409, stale revision 412.",
    );
    const assignment = "submission:assigned:" + record.submissionId;
    const other = ["submission:assigned:other"];
    await command("GET", key, undefined, 403, "reviewer", other);
    const hidden = await command("GET", "", undefined, 200, "reviewer", other);
    assert.deepEqual(hidden, []);
    await command("GET", key + "/audit", undefined, 403, "reviewer", other);
    await command("PATCH", key + "/complete", {}, 403, "reviewer", other);
    await command("GET", key, undefined, 200, "reviewer", [assignment]);
    await command("PATCH", key + "/complete", {}, changed ? 422 : 200, "reviewer", [assignment]);
    await command("GET", key, undefined, 403, "reviewer");
    const state = await command("GET", key, undefined, 200);
    assert.equal(state.status, changed ? "submitted" : "complete");
    console.log(
      "GUI policy",
      changed ? "changed" : "original",
      "HTTP complete",
      changed ? 422 : 200,
      "stored",
      state.status,
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill();
      await exit;
    }
  }
}
