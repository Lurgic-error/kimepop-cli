const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { controls, lab, button } = require("../fixtures/operation-controls.cjs");

test(
  "release receipt actions retain the exact build, original attempt and independent result",
  {
    timeout: 280000,
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
  },
  async (t) => {
    const ctx = await lab(t, { node: true, signed: true, nodeRelease: true });
    const release = await ctx.release();
    const interrupted = await ctx.outcome(release, "deploy", true);
    const operator = process.env.KIMEPOP_RELEASE_RESULT_KEY;
    delete process.env.KIMEPOP_RELEASE_RESULT_KEY;
    const { page, dialog, errors, copied, open, press, close, observe, shot } = await controls(t, ctx);
    await open("releases", "View receipt");
    assert.equal((await ctx.status()).resultKey, false);
    assert.equal(await button(page, "Check outcome").count(), 0);
    await copied(button(page, "Copy commit"), release.commit);
    await copied(button(page, "Copy digest"), release.sha256);
    await press("View receipt");
    assert.ok((await dialog.innerText()).includes(interrupted.id));
    await copied(button(dialog, "Copy approval ID"), interrupted.release.approval);
    await copied(button(dialog, "Copy run ID"), interrupted.id);
    assert.equal(await button(dialog, "Check outcome").count(), 0);
    await close();
    const latest = page.locator(".ops-page section[role='alert']");
    const lookup = await observe("lookup", () => press("Check status", latest));
    assert.equal(lookup.id, interrupted.id);
    await copied(button(dialog, "Copy run ID"), interrupted.id);
    await close();
    process.env.KIMEPOP_RELEASE_RESULT_KEY = operator;
    await page.reload();
    const row = page.locator('[data-return-key="run-' + interrupted.id + '"]');
    await press(interrupted.title, row);
    await press("Check outcome", dialog);
    await copied(button(dialog, "Copy run ID"), interrupted.id);
    await shot("result-input");
    const packet = ctx.attestation(interrupted);
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "independent-result.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(packet)),
    });
    const inspected = await observe("inspectResult", () => press("Verify result", dialog));
    assert.equal(inspected.run, interrupted.id);
    await button(dialog, "Record as applied").waitFor();
    assert.ok((await dialog.innerText()).includes(interrupted.id));
    const saved = await observe("resolveResult", () => press("Record as applied", dialog));
    assert.equal(saved.run, interrupted.id);
    await dialog.waitFor({ state: "hidden" });
    await page.reload();
    await row.getByText("Confirmed applied", { exact: true }).waitFor();
    await press(interrupted.title, row);
    const proof = await dialog.innerText();
    assert.ok(proof.includes(saved.digest));
    assert.ok(proof.includes(release.commit));
    assert.ok(proof.includes("Outcome unknown"));
    assert.equal(await button(dialog, "Check outcome").count(), 0);
    await close();
    const { runs } = await ctx.status();
    const launched = runs.filter((r) => r.kind === "execute");
    assert.equal(launched.length, 1);
    assert.equal(launched[0].id, interrupted.id);
    assert.equal(launched[0].status, "Outcome unknown");
    assert.equal(launched[0].result.digest, saved.digest);
    assert.equal(fs.readFileSync(ctx.invocations, "utf8"), "deploy\n");
    assert.deepEqual(errors, []);
  },
);
