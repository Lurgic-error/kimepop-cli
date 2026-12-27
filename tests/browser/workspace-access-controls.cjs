const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const setup = require("../workspace-fixture.cjs");
const { controls, button } = require("../fixtures/operation-controls.cjs");

test(
  "Local sign-in surfaces a locked review and ignores its replacement after returning to services",
  { timeout: 100000 },
  async (t) => {
    const previous = process.env.KIMEPOP_GUI_HOME;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-access-review-"));
    process.env.KIMEPOP_GUI_HOME = home;
    t.after(() => {
      if (previous === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = previous;
      fs.rmSync(home, { recursive: true, force: true });
    });
    const app = await setup(t, "node", "standalone");
    const { revision } = await app.read();
    const { page, open, press, dialog, errors, shot, requestFor } = await controls(t, app);
    const endpoint = "/workspace-access";
    const reviews = (response) => requestFor(response.request(), "review", endpoint);
    const actions = [];
    page.on("request", (r) => {
      if (r.url() === app.origin + endpoint) actions.push(r.postDataJSON().action);
    });
    const editor = page.locator("#editor");
    const trigger = button(editor, "Set up identity");
    const alert = editor.getByRole("alert").filter({ hasText: "Refresh the changed workspace" });
    await open("workspace&task=local-sign-in", "Set up identity");
    // Only a new sentinel in this disposable workspace. The host still
    // performs its normal ownership and lock checks on every review.
    const lock = path.join(app.root, ".kimepop-workspace.lock");
    fs.writeFileSync(lock, "fixture", { flag: "wx" });
    const [blocked] = await Promise.all([page.waitForResponse(reviews), trigger.press("Enter")]);
    assert.equal(blocked.status(), 422);
    await alert.waitFor();
    assert.ok(await alert.evaluate((el) => el === document.activeElement));
    assert.equal(await dialog.count(), 0);
    assert.equal(fs.readFileSync(lock, "utf8"), "fixture");
    await shot("review-blocked");
    fs.unlinkSync(lock);

    // Keep a real server response in transit while leaving the access page.
    let release;
    const resume = new Promise((resolve) => (release = resolve));
    await page.route(
      app.origin + endpoint,
      async (route) => {
        const response = await route.fetch();
        await resume;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const awaitingReview = page.waitForResponse(reviews);
    try {
      await trigger.click();
      await editor.getByText(/Preparing review for identity/).waitFor();
      assert.ok(await trigger.isDisabled());
      assert.ok(await button(editor, "Refresh status").isDisabled());
      await press("Back to services", editor);
      await page.getByLabel("Find services").fill("supplier");
    } finally {
      release();
    }
    const late = await awaitingReview;
    assert.equal(late.status(), 200);
    await late.finished();
    await page.getByLabel("Find services").press("End");
    assert.equal(await page.getByLabel("Find services").inputValue(), "supplier");
    assert.equal(await dialog.count(), 0);
    assert.ok(await button(editor, "Open vendors").isVisible());

    await press("Local sign-in", editor);
    const [fresh] = await Promise.all([page.waitForResponse(reviews), trigger.click()]);
    assert.equal(fresh.status(), 200);
    assert.ok((await fresh.json()).id !== (await late.json()).id, "require a fresh approval");
    await dialog.getByRole("checkbox").waitFor();
    assert.equal(await dialog.getByRole("checkbox").isChecked(), false);
    await press("Cancel", dialog);
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await trigger.evaluate((el) => el === document.activeElement));
    assert.deepEqual(actions, ["list", "review", "review", "list", "review"]);
    const result = await app.request(endpoint, { action: "list", revision });
    assert.equal(result.services.find((s) => s.name === "identity").status, "available");
    assert.equal((await app.read()).revision, revision);
    assert.deepEqual(errors, []);
  },
);
