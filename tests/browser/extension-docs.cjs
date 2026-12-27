const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { catalogue } = require("../fixtures/extension-docs.cjs");
const { lab, go, button } = require("../fixtures/release-lab.cjs");

async function header({ page, shot }, name, exporter) {
  const trigger = button(page, "Verify extensions");
  for (const width of [1440, 768, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 620 : 860 });
    await page.emulateMedia({ colorScheme: width === 1440 ? "light" : "dark" });
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
    await (exporter || trigger).scrollIntoViewIfNeeded();
    await shot(name + "-" + width);
    const buttons = page.locator("header").filter({ has: trigger }).getByRole("button");
    const rects = await buttons.evaluateAll((list) =>
      list.map((n) => ({ h: n.offsetHeight, w: n.offsetWidth, visible: n.scrollWidth <= n.clientWidth + 1 })),
    );
    assert.equal(rects.length, exporter ? 3 : 2);
    assert.ok(rects.every((r) => r.visible && r.h === rects[0].h && Math.abs(r.w - rects[0].w) <= 1));
    assert.ok(
      await page
        .locator("header")
        .filter({ has: trigger })
        .locator("h2")
        .evaluate((heading) => {
          const count = heading.querySelector("small").getBoundingClientRect();
          const title = heading.getBoundingClientRect();
          return (
            Math.abs(count.y + count.height / 2 - title.y - title.height / 2) < 1 &&
            count.right <= title.right + 1
          );
        }),
    );
    for (const [label, title] of [
      ["Verify extensions", "Verify signed extensions?"],
      ["Add extension", "Add signed extension"],
    ]) {
      const action = button(page, label);
      await action.press("Enter");
      await page.locator("dialog[open]").getByText(title, { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
      assert.ok(await action.evaluate((n) => n === document.activeElement));
    }
  }
}

test(
  "Go exports exactly the verified extension docs and refuses replaced publisher keys or lock contents",
  { skip: !go, timeout: 130000 },
  async (t) => {
    const { ctx, expected, file, lock, revision, trusted } = await catalogue(t);
    const { page, errors, shot } = await ctx.open("plugins");
    const exporter = button(page, "Download docs");
    let exportsRequested = 0;
    page.on("request", (r) => {
      if (r.url() === ctx.origin + "/operations" && r.postDataJSON().action === "extensionDocs")
        exportsRequested++;
    });
    await exporter.waitFor();
    const get = async () => {
      const [file] = await Promise.all([page.waitForEvent("download"), exporter.press("Enter")]);
      assert.equal(file.suggestedFilename(), "desk-extensions.md");
      assert.deepEqual(fs.readFileSync(await file.path()), expected);
      assert.equal(
        await page
          .getByText(/Paths for places/)
          .locator("img")
          .count(),
        0,
      );
    };
    await get();
    const attempts = [];
    page.on("download", (d) => attempts.push(d.suggestedFilename()));
    process.env.KIMEPOP_EXTENSION_KEYS = "{}";
    await exporter.click();
    await page.getByText(/No documentation was downloaded/).waitFor();
    assert.equal(attempts.length, 0);
    process.env.KIMEPOP_EXTENSION_KEYS = trusted;
    const refresh = button(page.locator(".ops-message"), "Refresh");
    const [status] = await Promise.all([
      page.waitForResponse(
        (r) => r.url() === ctx.origin + "/operations" && r.request().postDataJSON().action === "status",
      ),
      refresh.press("Enter"),
    ]);
    assert.equal(status.status(), 200);
    assert.equal(status.request().postDataJSON().catalog, true);
    await refresh.waitFor({ state: "detached" });
    assert.equal(exportsRequested, 2, "Refreshing the catalog cannot retry the blocked export");
    assert.deepEqual(attempts, []);
    await header({ page, shot }, "extension-docs-retry", exporter);
    await get();
    assert.equal(exportsRequested, 3);
    assert.deepEqual(attempts, ["desk-extensions.md"]);
    assert.deepEqual(fs.readFileSync(file), lock);
    assert.equal((await ctx.project()).revision, revision);
    assert.equal((await ctx.status()).runs.length, 0);
    fs.writeFileSync(file, "{}");
    await ctx.call("extensionDocs", { revision }, 422);
    assert.deepEqual(errors, []);
  },
);

test(
  "Node projects retain signed extensions without claiming the Go catalog command",
  { timeout: 45000 },
  async (t) => {
    const ctx = await lab(t, { node: true });
    const { page, errors, shot } = await ctx.open("plugins");
    assert.equal(await button(page, "Download docs").count(), 0);
    await header({ page, shot }, "extension-docs-node");
    await ctx.call("extensionDocs", {}, 422);
    assert.deepEqual(errors, []);
  },
);
