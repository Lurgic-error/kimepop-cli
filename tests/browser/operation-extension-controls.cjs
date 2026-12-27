const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { catalogue } = require("../fixtures/extension-docs.cjs");
const { controls, button, go } = require("../fixtures/operation-controls.cjs");

test(
  "verified extension output and a copied field stay with the chosen service module",
  {
    timeout: 160000,
    skip: !go,
  },
  async (t) => {
    const { ctx, file, lock, revision } = await catalogue(t, { multiple: true });
    const { page, dialog, copied, observe, press, close, open, errors, shot } = await controls(t, ctx);
    const pkg = (await ctx.call("status", { catalog: true })).signed.find((p) => p.name === "places");
    assert.match(pkg.sha256, /^[a-f0-9]{64}$/);
    await open("plugins", "Use fields");
    const row = page.locator('[data-return-key="extension-places"]');
    await press("Details", row);
    await copied(button(dialog, "Copy checksum"), pkg.sha256);
    const render = await observe("extensionRender", () => press("Render summary", dialog));
    assert.equal(render.name, "places");
    assert.equal(render.sha256, pkg.sha256);
    await copied(button(dialog, "Copy output"), "desk");
    assert.equal(await dialog.locator("img").count(), 0);
    await close();
    await press("Use fields", row);
    const module = dialog.getByRole("button", { name: /^Module · / });
    const initial = (await module.innerText()).trim();
    const chosen = initial === "warehouse" ? "item" : "warehouse";
    const untouched = chosen === "item" ? "warehouse" : "item";
    await module.press("Enter");
    await page.getByRole("option", { name: chosen, exact: true }).click();
    await button(dialog, "Module · " + chosen).waitFor();
    const copiedFields = await observe("extensionFields", () => press("Copy fields", dialog));
    assert.equal(copiedFields.sha256, pkg.sha256);
    await page.waitForURL((u) => u.searchParams.get("module") === chosen);
    await page.locator('input[value="region"]').first().waitFor();
    assert.equal((await ctx.project()).revision, revision);
    await press("Console");
    await page.locator('[data-view="jobs"]').click();
    const note = page.locator(".ops-item").filter({ hasText: "Unapplied changes" });
    await press("Review changes", note);
    await button(dialog, "Apply changes").waitFor({ timeout: 45000 });
    await shot("extension-target");
    await press("Apply changes", dialog);
    await button(dialog, "Done").waitFor({ timeout: 60000 });
    await press("Done", dialog);
    const project = await ctx.project();
    assert.notEqual(project.revision, revision);
    const fields = (n) =>
      project.design.modules.find((m) => m.name === n).fields.filter((f) => f.name === "region");
    assert.equal(fields(chosen).length, 1);
    assert.equal(fields(untouched).length, 0);
    assert.deepEqual(fs.readFileSync(file), lock);
    assert.deepEqual(errors, []);
  },
);
