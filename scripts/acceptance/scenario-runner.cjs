const test = require("node:test"),
  assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path"),
  fs = require("node:fs"),
  os = require("node:os");
const { chromium } = require("playwright");

test(
  "Run, cancel and export independent Go rule and loopback HTTP evidence from a reviewed module",
  { timeout: 600000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-runner-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const design = require("../../examples/regulatory/http-scenario.kimepop.json");
    const source = path.join(dir, "casework/services/casework");
    const host = await require("../../gui/server")({ port: 0, chooseFolder: async () => source });
    t.after(() => host.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1040, height: 800 } });
    const b = (name) => page.getByRole("button", { name, exact: true });
    const origin = "http://127.0.0.1:" + host.address().port;
    await page.goto(origin + "/?view=rules&module=submission");
    await b("Save design").waitFor();
    await page.locator("#upload").setInputFiles({
      name: "fixture.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(design)),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    await page.goto(origin + "/?view=rules&module=submission");
    await b("Run scenarios").click();
    await b("Scenario coverage").click({ timeout: 4000 });
    const detail = page.getByRole("dialog", { name: "Scenario coverage" });
    assert.match(await detail.innerText(), /2 scenarios/);
    assert.match(await detail.innerText(), /3 unique operations/);
    assert.match(await detail.innerText(), /5 requests/);
    assert.equal(await b("Run generated tests").count(), 0);
    await b("Close").click();
    fs.writeFileSync(path.join(dir, "design.json"), JSON.stringify(design));
    const opts = { cwd: dir, timeout: 240000, stdio: "pipe" };
    execFileSync(process.env.KIMEPOP_GO, ["build-design", "design.json", "-o", "project.zip"], opts);
    execFileSync("unzip", ["-q", "project.zip"], opts);
    await b("Open project").click();
    await b("Choose folder…").click();
    await page.waitForURL(/#project=/, { timeout: 90000 });
    const hash = new URL(page.url()).hash;
    await page.goto(origin + "/?edit&view=rules&module=submission" + hash);
    await b("Scenario coverage").click({ timeout: 30000 });
    const review = async () => {
      await b("Run generated tests").click();
      await detail
        .getByText(/temporary SQLite/)
        .first()
        .waitFor();
      await b("Start tests").click();
    };
    await review();
    await b("Cancel run").click();
    await detail.getByText(/Run cancelled/).waitFor();
    await review();
    await detail.getByText(/3 passed · 0 failed · 0 skipped/).waitFor({ timeout: 240000 });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    assert.ok(await detail.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    const download = page.waitForEvent("download");
    await b("Export results").click();
    const evidence = JSON.parse(fs.readFileSync(await (await download).path()));
    assert.equal(evidence.checks.length, 3);
    assert.equal(evidence.checks.filter((c) => c.kind === "http").length, 1);
    assert.equal(evidence.requests, 5);
    assert.equal(evidence.scenarios, 2);
    assert.ok(evidence.assertions >= 19);
    assert.equal(evidence.operations.length, 3);
    assert.doesNotMatch(JSON.stringify(evidence), /TRIAL-1|academic|token|proposal|authorization/i);
    await b("Failures only").click();
    assert.match(await detail.innerText(), /No failed checks/);
    assert.equal(await b("Export results").isEnabled(), false);
  },
);

test(
  "Changing a rule exposes failed requests and switching targets retires old results",
  {
    timeout: 600000,
  },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-changing-rule-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const design = structuredClone(require("../../examples/regulatory/http-scenario.kimepop.json"));
    design.modules[0].behavior.workflowPolicy.rules[0].condition.any[0].all[1].field = "signoff";
    fs.writeFileSync(path.join(dir, "design.json"), JSON.stringify(design));
    const opts = { cwd: dir, timeout: 240000, stdio: "pipe" };
    execFileSync(process.env.KIMEPOP_GO, ["build-design", "design.json", "-o", "project.zip"], opts);
    execFileSync("unzip", ["-q", "project.zip"], opts);
    const source = path.join(dir, "casework/services/casework");
    const host = await require("../../gui/server")({ port: 0, chooseFolder: async () => source });
    t.after(() => host.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, reducedMotion: "reduce" });
    const b = (name) => page.getByRole("button", { name, exact: true });
    const origin = "http://127.0.0.1:" + host.address().port;
    await page.goto(origin);
    await b("Open project").click();
    await b("Choose folder…").click();
    await page.waitForURL(/#project=/, { timeout: 90000 });
    await page.goto(origin + "/?edit&view=rules&module=submission" + new URL(page.url()).hash);
    await b("Scenario coverage").click();
    const detail = page.getByRole("dialog", { name: "Scenario coverage" });
    const run = async () => {
      await b("Run generated tests").click();
      await b("Start tests").click();
    };
    await run();
    await detail.getByText(/1 passed · 2 failed · 0 skipped/).waitFor({ timeout: 240000 });
    await b("Failures only").click();
    assert.match(await detail.innerText(), /complete expected 200, observed 422/);
    const download = page.waitForEvent("download");
    await b("Export results").click();
    const evidence = JSON.parse(fs.readFileSync(await (await download).path()));
    assert.deepEqual(
      evidence.checks.map((c) => [c.id, c.result]),
      [
        ["endorsed", "fail"],
        ["endorsed", "fail"],
      ],
    );
    assert.equal(evidence.scope, "failed");
    assert.equal(evidence.scenarios, 1);
    assert.equal(evidence.requests, 5);
    assert.deepEqual(evidence.checks.find((c) => c.kind === "http").mismatch, {
      command: "complete",
      expected: 200,
      observed: 422,
    });
    assert.doesNotMatch(JSON.stringify(evidence), /TRIAL-1|academic|token|proposal|authorization/i);
    const target = detail.getByRole("button", { name: /^Test target · / });
    await target.press("Enter");
    await page.getByRole("listbox", { name: "Test target" }).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await target.evaluate((e) => document.activeElement === e));
    assert.equal(await b("Export results").count(), 1);
    await target.click();
    await page.getByRole("option", { name: "Rules only", exact: true }).click();
    assert.equal(
      await b("Export results").count(),
      0,
      "Changing test target must retire the previous target's results",
    );
    await run();
    await detail.getByText(/1 passed · 1 failed · 0 skipped/).waitFor({ timeout: 240000 });
    assert.doesNotMatch(await detail.innerText(), /observed 422/);
  },
);
