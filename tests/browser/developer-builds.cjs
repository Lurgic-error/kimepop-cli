const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { lab, go, button, digest } = require("../fixtures/release-lab.cjs");
const confirmation = require("../fixtures/operation-confirmation.cjs");

test(
  "direct operation response saves one private Go binary for the reviewed revision",
  { skip: !go, timeout: 350000 },
  async (t) => {
    const ctx = await lab(t);
    const { page, errors, shot } = await ctx.open();
    const request = confirmation(page, "buildExport", ctx.revision);
    const name = process.platform === "win32" ? "desk.exe" : "desk";
    await button(page, "Build binary").press("Enter");
    const review = page.getByRole("dialog", { name: "Build " + name + "?", exact: true });
    await review.getByText(ctx.revision, { exact: true }).waitFor();
    assert.match(await review.innerText(), /unsigned binary/);
    assert.equal((await ctx.status()).builds.length, 0);
    const sent = await request.start(() => button(review, "Build binary").click());
    assert.equal(sent.format, "binary");
    await ctx.completed(sent.id);
    const download = button(page, "Download " + name);
    await download.waitFor();
    const { builds, releases, runs } = await ctx.status();
    assert.equal(builds.length, 1);
    const [record] = builds;
    assert.equal(record.id, sent.id);
    assert.equal(record.revision, ctx.revision);
    assert.equal(record.name, name);
    assert.equal(record.format, "binary");
    assert.equal(releases.length, 0);
    assert.deepEqual(
      runs.filter((r) => r.kind === "buildExport").map((r) => r.id),
      [sent.id],
    );
    const [file] = await Promise.all([page.waitForEvent("download"), download.press("Enter")]);
    const content = fs.readFileSync(await file.path());
    assert.equal(file.suggestedFilename(), name);
    assert.equal(content.length, record.size);
    assert.ok(content.length > 1 << 20);
    assert.equal(digest(content), record.sha256);
    await page.reload();
    await download.waitFor();
    assert.equal(await button(page, "Build binary").isDisabled(), true);
    assert.deepEqual((await ctx.status()).builds, builds);
    assert.equal(fs.readFileSync(path.join(ctx.root, "bin", "desk"), "utf8"), "authored binary");
    assert.equal(fs.readFileSync(path.join(ctx.root, "bin", "desk.zip"), "utf8"), "authored package");
    assert.equal((await ctx.project()).revision, ctx.revision);
    assert.equal(fs.existsSync(ctx.invocations), false);
    await shot("build-direct");
    request.once();
    assert.deepEqual(errors, []);
  },
);

test(
  "Go developer builds recover a lost response, verify exported bytes and remove one private artifact",
  { skip: !go, timeout: 350000 },
  async (t) => {
    const ctx = await lab(t);
    const { page, errors, shot } = await ctx.open();
    const dialog = page.getByRole("dialog");
    const submitted = [];
    await page.route("**/operations", async (route) => {
      const data = route.request().postDataJSON();
      if (data.action === "buildExport") {
        submitted.push(data.id);
        if (submitted.length === 1) {
          const receipt = await route.fetch();
          assert.equal(receipt.status(), 200);
          return route.abort();
        }
      }
      return route.continue();
    });
    const open = button(page, "Package ZIP");
    await open.waitFor();
    await shot("build-available");
    await open.press("Enter");
    assert.match(await dialog.innerText(), /desk\.zip/);
    assert.match(await dialog.innerText(), /unsigned/i);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(submitted.length, 0);
    await open.click();
    await button(dialog, "Build ZIP").click();
    await button(page, "Check status").waitFor();
    await page.reload();
    const download = button(page, "Download desk.zip");
    await download.waitFor({ timeout: 210000 });
    assert.equal(submitted.length, 1);
    const state = await ctx.status();
    const [record] = state.builds;
    assert.equal(record.id, submitted[0]);
    assert.equal(state.releases.length, 0);
    assert.equal((await ctx.project()).revision, ctx.revision);
    assert.equal(fs.readFileSync(path.join(ctx.root, "bin", "desk.zip"), "utf8"), "authored package");
    const [file] = await Promise.all([page.waitForEvent("download"), download.press("Enter")]);
    const data = fs.readFileSync(await file.path());
    assert.equal(file.suggestedFilename(), "desk.zip");
    assert.equal(digest(data), record.sha256);
    const files = unzipSync(data);
    const binary = process.platform === "win32" ? "desk.exe" : "desk";
    assert.deepEqual(Object.keys(files).sort(), ["SHA256SUMS", binary]);
    assert.equal(Buffer.from(files.SHA256SUMS).toString(), digest(files[binary]) + "  " + binary + "\n");
    const downloads = [];
    page.on("download", (entry) => downloads.push(entry));
    let requested = 0;
    page.on("request", (r) => {
      if (r.url() === ctx.origin + "/operations" && r.postDataJSON().action === "downloadBuild") requested++;
    });
    // The client independently checks the received transport bytes.
    const corrupt = async (route) => {
      if (route.request().postDataJSON().action !== "downloadBuild") return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: "application/octet-stream",
        body: Buffer.from("truncated"),
      });
    };
    await page.route("**/operations", corrupt);
    await download.click();
    await page
      .getByText(/No file was downloaded/i)
      .first()
      .waitFor();
    assert.equal(downloads.length, 0);
    await page.unroute("**/operations", corrupt);
    const refresh = button(page.locator(".ops-message"), "Refresh");
    const [status] = await Promise.all([
      page.waitForResponse(
        (r) => r.url() === ctx.origin + "/operations" && r.request().postDataJSON().action === "status",
      ),
      refresh.click(),
    ]);
    assert.equal(status.status(), 200);
    await refresh.waitFor({ state: "detached" });
    assert.deepEqual((await status.json()).builds, [record]);
    assert.equal(requested, 1, "Refreshing the list cannot repeat a failed download");
    assert.equal(downloads.length, 0);
    const [retry] = await Promise.all([page.waitForEvent("download"), download.press("Enter")]);
    assert.equal(retry.suggestedFilename(), record.name);
    assert.equal(digest(fs.readFileSync(await retry.path())), record.sha256);
    assert.equal(requested, 2);
    assert.equal(downloads.length, 1);
    assert.deepEqual(submitted, [record.id]);
    const remove = button(page, "Remove desk.zip");
    for (const [width, height, theme] of [
      [768, 800, "dark"],
      [320, 640, "light"],
      [320, 480, "forced"],
    ]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({
        colorScheme: theme === "dark" ? "dark" : "light",
        forcedColors: theme === "forced" ? "active" : "none",
      });
      await page.evaluate(
        (px) => (document.documentElement.style.fontSize = px < 400 ? "200%" : "100%"),
        width,
      );
      await remove.scrollIntoViewIfNeeded();
      const dims = await Promise.all([download.boundingBox(), remove.boundingBox()]);
      assert.equal(dims[0].height, dims[1].height);
      await shot("build-" + theme);
      await remove.press("Enter");
      assert.match(await dialog.innerText(), /desk\.zip/);
      assert.ok((await dialog.innerText()).includes(record.sha256));
      await button(dialog, "Remove build").scrollIntoViewIfNeeded();
      await shot("build-remove-" + theme);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal((await ctx.status()).builds.length, 1);
    }
    await remove.click();
    await button(dialog, "Remove build").click();
    await remove.waitFor({ state: "detached" });
    assert.equal((await ctx.status()).builds.length, 0);
    await page.reload();
    await open.waitFor();
    assert.equal(await download.count(), 0);
    assert.equal((await ctx.project()).revision, ctx.revision);
    assert.equal(fs.existsSync(ctx.invocations), false);
    assert.deepEqual(errors, []);
  },
);
