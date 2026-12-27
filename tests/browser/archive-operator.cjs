const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const fixture = require("../fixtures/archive-operator.cjs");
const { setTimeout: wait } = require("node:timers/promises");

test(
  "Private file lock, reload during PUT and HEAD, version and reviewed bytes",
  {
    skip: !process.env.KIMEPOP_GUI_TEST_GO,
    timeout: 90000,
  },
  async (t) => {
    const { root, stateDir, bytes, seen, profile, provision, config } = await fixture(t);
    const server = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(8000);
    const by = (name) => page.getByRole("button", { name, exact: true });
    const click = (name) => by(name).first().click();
    const requests = [];
    const errors = [];
    page.on("pageerror", () => errors.push("page error"));
    page.on("request", (req) => {
      if (new URL(req.url()).pathname === "/archive-operator") requests.push(req.postDataJSON());
    });
    const card = page.locator(".archive-operator section");
    const dialog = page.getByRole("dialog", { name: "Lock one file" });
    const capture = async (name, container = card) => {
      const box = await container.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= page.viewportSize().width + 1);
      assert.equal(await container.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "archive-file-" + name + ".png") });
    };

    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await click("Open project");
    await click("Choose folder…");
    await click("Console");
    await click("Audit log");
    await page.getByText("Write activity appears after the first operation.").waitFor();
    await click("Set up file archive");
    await page
      .getByRole("dialog")
      .getByText(/archive-operator\.json/)
      .waitFor();
    await capture("setup", page.getByRole("dialog"));
    await page.keyboard.press("Escape");
    assert.equal(await by("Set up file archive").evaluate((el) => document.activeElement === el), true);
    provision();
    await click("Reload file");
    await by("Review file lock").waitFor();
    await page.getByText(/To lock console activity, configure archive\.json/).waitFor();
    await card.getByText("BIN file", { exact: true }).waitFor();
    await card.getByText(/clear this selection/).waitFor();
    const staged = await card
      .locator("header button")
      .evaluateAll((buttons) => buttons.map((b) => b.offsetHeight));
    assert.equal(staged.length, 2);
    assert.equal(new Set(staged).size, 1);
    fs.renameSync(config, config + ".held");
    await click("Reload file");
    await by("Set up file archive").waitFor();
    assert.equal(await card.getByText(profile.file, { exact: true }).count(), 0);
    fs.renameSync(config + ".held", config);
    await click("Reload file");
    await by("Review file lock").waitFor();
    await card.scrollIntoViewIfNeeded();
    await capture("wide");
    const [heading, control] = await Promise.all([
      card.getByRole("heading").boundingBox(),
      by("Review file lock").boundingBox(),
    ]);
    assert.ok(Math.abs(heading.y + heading.height / 2 - control.y - control.height / 2) <= 1);
    await by("Review file lock").focus();
    await page.keyboard.press("Enter");
    await dialog.getByText(profile.file, { exact: true }).waitFor();
    assert.ok((await dialog.innerText()).includes(profile.sha256));
    await page.keyboard.press("Escape");
    assert.equal(await by("Review file lock").evaluate((el) => document.activeElement === el), true);
    assert.equal(seen.puts.length, 0);
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 768, height: 860 });
    await click("Review file lock");
    await capture("medium", dialog);
    const hashLines = await dialog
      .locator("dt")
      .filter({ hasText: "SHA-256" })
      .evaluate((label) => {
        const range = document.createRange();
        range.selectNodeContents(label);
        return range.getClientRects().length;
      });
    await click("Cancel");
    await page.setViewportSize({ width: 320, height: 700 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await by("Review file lock").scrollIntoViewIfNeeded();
    await capture("narrow");
    await click("Review file lock");
    const reviewStart = await dialog.evaluate((node) => node.scrollTop);
    await by("Lock 1 file").scrollIntoViewIfNeeded();
    await capture("confirm", dialog);
    const reach = await by("Lock 1 file").boundingBox();
    assert.ok(reach.y >= 0 && reach.y + reach.height <= 700);
    const heights = await dialog
      .locator("footer button")
      .evaluateAll((items) => items.map((i) => i.offsetHeight));
    assert.equal(new Set(heights).size, 1);
    let resume;
    seen.valid = false;
    seen.waitPut = new Promise((resolve) => {
      resume = resolve;
    });
    // Let the host accept the real request, then drop only its HTTP reply.
    await page.route("**/archive-operator", async (route) => {
      if (route.request().postDataJSON().action !== "put") return route.continue();
      const accepted = await route.fetch();
      assert.equal(accepted.status(), 200);
      await accepted.dispose();
      await route.abort("failed");
    });
    await click("Lock 1 file");
    await card.getByText(/Outcome unknown.*retrieve this attempt/).waitFor();
    for (let i = 0; i < 80 && !seen.puts.length; i++) await wait(50);
    assert.equal(seen.puts.length, 1);
    provision({ head: profile.head.replace("/batch", "/other"), put: profile.put.replace("/batch", "/other") });
    await click("Check status");
    await card.getByText(/Restore the original profile/).waitFor();
    assert.equal(await by("Review file lock").count(), 0);
    provision();
    await click("Check status");
    await card.getByText(/Sending/).waitFor();
    await page.reload();
    await card.getByText(/Sending/).waitFor();
    resume();
    await card.getByText(/Outcome unknown/).waitFor();
    await page.reload();
    await by("Check status").waitFor();
    assert.equal(await by("Review file lock").count(), 0);
    await click("Check status");
    await card.getByText(/Checking/).waitFor();
    await card.getByText(/Outcome unknown/).waitFor();
    assert.equal(seen.checks, 2);
    seen.waitHead = new Promise((resolve) => {
      resume = resolve;
    });
    seen.valid = true;
    await click("Check status");
    await card.getByText(/Checking/).waitFor();
    await page.reload();
    await card.getByText(/Checking/).waitFor();
    resume();
    await by("Verify file").waitFor();
    await card.getByText("file-v1", { exact: true }).waitFor();
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await card.scrollIntoViewIfNeeded();
    await capture("forced");
    await page.setViewportSize({ width: 1180, height: 920 });
    await page.emulateMedia({ forcedColors: "none", colorScheme: "light" });
    await page.reload();
    await by("Verify file").waitFor();
    await click("Verify file");
    await by("Verify file").waitFor();
    await card.scrollIntoViewIfNeeded();
    await capture("receipt");
    const download = page.waitForEvent("download");
    await click("Save file receipt");
    const proof = JSON.parse(fs.readFileSync(await (await download).path(), "utf8"));
    assert.deepEqual(proof, {
      version: "file-v1",
      bytes: bytes.length,
      sha256: profile.sha256,
      mode: "COMPLIANCE",
      retainUntil: profile.until,
    });
    const journal = require("../../gui/activity")(stateDir, root).inspect();
    assert.equal(
      journal.events.filter((r) => r.description === "Lock private archive file" && r.state === "pending")
        .length,
      1,
    );
    assert.equal(
      journal.events.filter((r) => r.description === "Verify private archive file" && r.state === "complete")
        .length,
      2,
    );
    await page.getByText(/Local checks passed for 8 receipts/).waitFor();
    assert.equal(await page.getByText("Verify private archive file", { exact: true }).count(), 6);
    assert.equal(seen.checks, 4);
    assert.equal(seen.headers, true);
    assert.deepEqual(seen.puts, [bytes]);
    assert.equal(requests.filter((r) => r.action === "put").length, 1);
    assert.equal(requests.filter((r) => r.action === "verify").length, 3);
    assert.doesNotMatch(
      JSON.stringify(requests),
      /attestation|encrypted|file-v1|put=|head=|arn:aws|Synthetic|127\.0\.0\.1/,
    );
    assert.doesNotMatch(await page.locator("body").innerText(), /put=|head=|arn:aws|Synthetic/);
    assert.equal(fs.readFileSync(path.join(stateDir, "archive-files", profile.file)).equals(bytes), true);
    assert.equal(errors.length, 0);
    assert.deepEqual(
      {
        strayValues: /\b(?:true|false|undefined|null)\b/.test(await card.innerText()),
        reviewStart,
        hashLines,
      },
      { strayValues: false, reviewStart: 0, hashLines: 1 },
    );
  },
);
