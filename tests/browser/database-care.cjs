const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const prepare = require("../fixtures/database-care.cjs");
const gui = require("../../gui/server");

test(
  "Go database maintenance keeps the exact task, rechecks the batch and recovers one completed write",
  {
    timeout: 210000,
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GUI_TEST_GO,
  },
  async (t) => {
    const { root, sql, run, addDefault } = await prepare(t, undefined, { projection: true });
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
    page.setDefaultTimeout(14000);
    const origin = "http://127.0.0.1:" + server.address().port;
    const chosen = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
    assert.equal(chosen.status(), 200);
    const { session } = await chosen.json();
    const errors = [],
      submissions = [];
    let lookups = 0;
    page.on("pageerror", (err) => errors.push(err.name));
    page.on("request", (req) => {
      if (req.url().endsWith("/fields/apply")) {
        const d = req.postDataJSON();
        submissions.push([d.kind, d.target, d.count, !!d.confirmed]);
      }
      if (req.url().endsWith("/fields/status")) lookups++;
    });
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const dialog = (name) => page.getByRole("dialog", { name, exact: true });
    const shot = async (label) => {
      if (process.env.KP_AXE && !label.includes("forced")) {
        const violations = await page.evaluate(async () => {
          const target = document.querySelector("dialog[open]");
          const result = await window.axe.run(target, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          });
          return result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]);
        });
        assert.deepEqual(violations, []);
      }
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "care-" + label + ".png") });
    };
    const trigger = btn("Inspect database");
    await page.goto(origin + "/?view=migrations#project=" + session);
    await btn("Refresh history").waitFor();
    assert.equal(await trigger.count(), 1, "eligible project has an inspection action");
    const open = async () => {
      await trigger.press("Enter");
      await dialog("Database maintenance").waitFor();
    };
    const confirm = async (label) => {
      assert.ok(await btn(label).isDisabled());
      const operator = page.getByLabel("Operator ID", { exact: true });
      const edited =
        (await operator.inputValue()) === "approved-fixture" ? "second-fixture" : "approved-fixture";
      await operator.fill("not valid");
      assert.equal(await operator.getAttribute("aria-invalid"), "true");
      await operator.fill(edited);
      assert.ok(!(await operator.getAttribute("aria-invalid")));
      await page.keyboard.press("Escape");
      await dialog("Discard review?").waitFor();
      await btn("Keep editing").press("Enter");
      assert.equal(await operator.inputValue(), edited);
      await page.getByRole("checkbox", { name: "I have a backup and paused writes" }).check();
      assert.ok(await btn(label).isEnabled());
    };
    const verify = async (d) => {
      const overflow = await d.evaluate((el) => {
        const body = el.querySelector(".body");
        const buttons = [...el.querySelectorAll("footer button")];
        return [
          el.scrollWidth - el.clientWidth,
          body.scrollWidth - body.clientWidth,
          Math.max(...buttons.map((b) => b.clientHeight)) - Math.min(...buttons.map((b) => b.clientHeight)),
        ];
      });
      assert.ok(
        overflow.every((n) => n <= 1),
        "content and footer fit: " + overflow,
      );
      assert.doesNotMatch(
        await d.innerText(),
        /first-private|other-private|never show|private proof|hidden proof|[a-f0-9]{64}/,
      );
    };
    await open();
    const main = dialog("Database maintenance");
    await main.getByText("claim.source", { exact: true }).waitFor();
    const plans = main.locator("details").filter({ hasText: "Lookup plans" });
    const toggle = plans.locator("summary");
    await toggle.press("Enter");
    assert.equal(await plans.evaluate((el) => el.open), true);
    await toggle.press("Space");
    assert.equal(await plans.evaluate((el) => el.open), false);
    await toggle.click();
    assert.equal(await plans.evaluate((el) => el.open), true);
    await verify(main);
    await shot("inspect");
    const readRecords = () => sql("SELECT module,id,version,data FROM kp_records ORDER BY id");
    const beforeProjection = await readRecords();
    assert.equal((await sql("SELECT COUNT(*) n FROM kp_entity_asset"))[0].n, 0);
    await btn("Review repair for asset").click();
    const projection = dialog("Rebuild projection");
    await projection.waitFor();
    assert.deepEqual(await projection.locator("dd").allTextContents(), ["0", "2"]);
    await verify(projection);
    await confirm("Rebuild projection");
    await shot("projection");
    await btn("Rebuild projection").click();
    await dialog("Projection rebuilt").waitFor();
    await btn("Done").click();
    assert.deepEqual(await readRecords(), beforeProjection);
    assert.equal((await sql("SELECT COUNT(*) n FROM kp_entity_asset"))[0].n, 2);
    assert.equal((await sql("SELECT COUNT(*) n FROM kp_audit"))[0].n, 0);
    await open();
    await btn("Review statistics").click();
    await dialog("Refresh database statistics").waitFor();
    const unchanged = page.getByLabel("Operator ID", { exact: true });
    await unchanged.fill("temporary");
    await unchanged.fill("");
    await page.keyboard.press("Escape");
    await main.waitFor({ state: "hidden" });
    assert.ok(await trigger.evaluate((el) => el === document.activeElement));
    assert.equal(submissions.length, 1);
    await open();
    await btn("Review statistics").click();
    await confirm("Refresh statistics");
    const back = dialog("Refresh database statistics").getByRole("button", { name: "Back", exact: true });
    await back.press("Enter");
    const discard = dialog("Discard review?");
    assert.equal(await discard.count(), 1, "Back protects entered operator and confirmation");
    await discard.getByRole("button", { name: "Keep editing" }).press("Enter");
    assert.ok(await back.evaluate((el) => el === document.activeElement));
    assert.equal(await page.getByLabel("Operator ID", { exact: true }).inputValue(), "approved-fixture");
    assert.ok(await btn("Refresh statistics").isEnabled());
    await back.click();
    await discard.getByRole("button", { name: "Discard review", exact: true }).click();
    await main.waitFor();
    await btn("Review statistics").click();
    await dialog("Refresh database statistics").waitFor();
    assert.equal(await page.getByLabel("Operator ID", { exact: true }).inputValue(), "");
    assert.ok(!(await page.getByRole("checkbox", { name: "I have a backup and paused writes" }).isChecked()));
    assert.equal(submissions.length, 1);
    await confirm("Refresh statistics");
    await btn("Refresh statistics").click();
    await dialog("Statistics refreshed").waitFor();
    await btn("Done").click();
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 768, height: 830 });
    const review = async () => {
      await btn("Review repair for claim.source").click();
      await dialog("Repair missing links").waitFor();
      await confirm("Clear 1 link");
    };
    await open();
    await review();
    await verify(dialog("Repair missing links"));
    await shot("review");
    await sql("UPDATE kp_records SET version=2 WHERE id='first-private'");
    await btn("Clear 1 link").click();
    await dialog("New review needed").waitFor();
    assert.equal((await sql("SELECT count(*) n FROM kp_audit"))[0].n, 0);
    await sql("UPDATE kp_records SET version=1 WHERE id='first-private'");
    await btn("Review again").click();
    await main.waitFor();
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "32px";
    });
    await verify(main);
    await shot("narrow");
    await review();
    await verify(dialog("Repair missing links"));
    await shot("narrow-link");
    await page.emulateMedia({ forcedColors: "active" });
    await verify(dialog("Repair missing links"));
    await shot("forced");
    await page.emulateMedia({ forcedColors: "none" });
    await page.route(
      "**/fields/apply",
      async (route) => {
        const result = await route.fetch();
        assert.equal((await result.json()).status, "complete");
        await route.abort("failed");
      },
      { times: 1 },
    );
    await btn("Clear 1 link").press("Enter");
    await dialog("Outcome unknown").waitFor();
    await page.reload();
    await dialog("Links repaired").waitFor();
    assert.ok(lookups >= 1);
    await btn("Done").click();
    run("migrate", "verify");
    assert.equal((await sql("SELECT count(*) n FROM kp_audit"))[0].n, 1);
    addDefault();
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.reload();
    await open();
    await btn("Review backfill for claim.category").click();
    await dialog("Backfill missing values").waitFor();
    await confirm("Fill 2 values");
    await shot("batch");
    await btn("Fill 2 values").click();
    await dialog("Batch complete").waitFor();
    await btn("Done").click();
    assert.deepEqual(submissions, [
      ["repair", "asset", 2, true],
      ["maintain", "review", 1, true],
      ["repair", "claim.source", 1, true],
      ["repair", "claim.source", 1, true],
      ["backfill", "claim.category", 2, true],
    ]);
    assert.equal((await sql("SELECT count(*) n FROM kp_audit"))[0].n, 3);
    run("migrate", "apply");
    run("migrate", "verify");
    assert.deepEqual(errors, []);
  },
);
