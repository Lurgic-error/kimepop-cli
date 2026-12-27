const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { host } = require("../fixtures/source-history.cjs");
const { controls, button } = require("../fixtures/operation-controls.cjs");
const fixture = require("../fixtures/archive-operator.cjs");

test(
  "private file lock returns a response and persists the exact uploaded version and receipt",
  { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 120000 },
  async (t) => {
    const { root, source, bytes, seen, provision, profile, stateDir } = await fixture(t);
    provision();
    const app = await host(root);
    t.after(() => app.close());
    const { page, open, dialog, errors, press, observe, requestFor } = await controls(t, app);
    const route = "/archive-operator";
    const card = page.locator(".archive-operator section");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    let sends = 0;
    page.on("request", (request) => {
      if (requestFor(request, "put", route)) sends++;
    });

    await open("audit", "Review file lock");
    await press("Review file lock", card);
    await dialog.getByText(profile.file, { exact: true }).waitFor();
    await dialog.getByText(sha256, { exact: true }).waitFor();
    await press("Cancel", dialog);
    await dialog.waitFor({ state: "hidden" });
    assert.equal(sends, 0);
    assert.equal(seen.puts.length, 0);
    assert.ok(await button(card, "Review file lock").evaluate((el) => el === document.activeElement));

    // A successful local POST can still be followed by a failed provider check.
    // Require the version and stored bytes before crediting the transfer.
    await press("Review file lock", card);
    const accepted = await observe("put", () => press("Lock 1 file", dialog), route);
    assert.equal(accepted.confirmed, true);
    await button(card, "Save file receipt").waitFor({ timeout: 65000 });
    assert.deepEqual(seen.puts, [bytes]);
    assert.equal(seen.headers, true);
    assert.ok(seen.checks > 0);

    await page.reload();
    await card.getByText(seen.version, { exact: true }).waitFor();
    const checks = seen.checks;
    await observe("verify", () => press("Verify file", card), route);
    await button(card, "Save file receipt").waitFor({ timeout: 65000 });
    assert.equal(seen.checks, checks + 1);
    const [download] = await Promise.all([page.waitForEvent("download"), press("Save file receipt", card)]);
    assert.deepEqual(JSON.parse(fs.readFileSync(await download.path(), "utf8")), {
      version: seen.version,
      bytes: bytes.length,
      sha256,
      retainUntil: profile.until,
      mode: "COMPLIANCE",
    });
    assert.equal(sends, 1);
    assert.deepEqual(seen.puts, [bytes]);
    assert.equal(seen.headers, true);
    assert.deepEqual(fs.readFileSync(source), bytes);
    const { events } = require("../../gui/activity")(stateDir, root).inspect();
    for (const description of ["Lock private archive file", "Verify private archive file"]) {
      const matched = events.filter((event) => event.description === description);
      assert.equal(matched.filter((event) => event.state === "pending").length, 1);
      assert.equal(matched.filter((event) => event.state === "complete").length, 1);
      assert.equal(new Set(matched.map((event) => event.id)).size, 1);
    }
    assert.deepEqual(errors, []);
  },
);
