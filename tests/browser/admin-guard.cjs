const test = require("node:test");
const assert = require("node:assert/strict");
const { open, project, key } = require("./fixture-admin-actions.cjs");

const guarded = (page) =>
  page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

// Native close() removes the open attribute immediately but queues "close".
// Probe that interval without racing a timer or relying on how a test driver
// answers the browser's native reload prompt.
function observeClose(dialog) {
  return dialog.evaluateHandle((node) => {
    const result = {};
    let delivered = false;
    node.addEventListener("close", () => { delivered = true; }, { once: true });
    const changes = new MutationObserver(() => {
      if (node.open) return;
      changes.disconnect();
      result.closePending = !delivered;
      result.guarded = !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    });
    changes.observe(node, { attributes: true, attributeFilter: ["open"] });
    return result;
  });
}

test("a closed tenant drawer releases reload for one lost-reply status lookup", { timeout: 180000 }, async (t) => {
  const { root, run } = project(t, "node");
  run("m", "product", "-f", "name:string!");
  const { page, route, click, button, field, fill, dialog, main, post, shot } = await open(t, root);
  await route("tenants");
  await page.setViewportSize({ width: 768, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
  await click("New tenant");
  const drawer = dialog("New tenant");
  assert.equal(await guarded(page), false);
  await fill("Tenant ID", "east");
  await fill("Service purpose", "orders");
  assert.equal(await guarded(page), true);
  await page.keyboard.press("Escape");
  await button("Keep editing", dialog("Unsaved changes")).press("Enter");
  assert.equal(await field("Tenant ID").inputValue(), "east");
  assert.equal(await guarded(page), true);
  await shot("guard-open");
  const closing = await observeClose(drawer);
  const commits = [], lookups = [];
  await page.route("**/tenants", async (route) => {
    const { action, id } = route.request().postDataJSON();
    if (action === "status") lookups.push(id);
    if (action !== "commit") return route.continue();
    const reply = await route.fetch({ timeout: 90000 });
    commits.push({ id, status: reply.status() });
    return route.abort("failed");
  });
  await fill("Tenant signing key", key());
  await click("Review tenant");
  await click("Create tenant", dialog("Create east?"));
  await button("Check status", main).waitFor({ timeout: 90000 });
  await drawer.waitFor({ state: "hidden" });
  assert.ok(await button("New tenant", main).isDisabled());
  assert.equal(commits.length, 1);
  assert.equal(commits[0].status, 200);
  assert.deepEqual(await closing.jsonValue(), { closePending: true, guarded: false });
  await shot("guard-unknown");
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.reload();
  await main.getByText("Tenant east created. Database verified.", { exact: true }).waitFor();
  await button("Open east", main).waitFor();
  const registry = await post("tenants", "list");
  assert.equal(commits.length, 1);
  assert.equal(lookups.length, 1);
  assert.equal(registry.tenants.length, 1);
  const [tenant] = registry.tenants;
  assert.ok(tenant.id && tenant.id === commits[0].id && tenant.id === lookups[0]);
  assert.equal(tenant.tenant, "east");
  assert.equal(tenant.status, "complete");
  assert.ok(await button("New tenant", main).isEnabled());
  await shot("guard-recovered");
});

test("rejected audit edits guard reload until discard is confirmed", { timeout: 90000 }, async (t) => {
  const { root } = project(t, "go");
  const { page, route, click, button, field, fill, dialog, shot } = await open(t, root);
  await route("audit");
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await click("Verify checkpoint");
  const form = dialog("Verify checkpoint");
  assert.equal(await guarded(page), false);
  await fill("Saved checkpoint", "KP1.invalid");
  await button("Check history", form).press("Enter");
  await form.getByText(/checkpoint does not match/).waitFor();
  assert.equal(await guarded(page), true);
  await shot("guard-rejected");
  await page.keyboard.press("Escape");
  await button("Cancel", dialog("Unsaved changes")).press("Enter");
  assert.equal(await field("Saved checkpoint").inputValue(), "KP1.invalid");
  assert.equal(await guarded(page), true);
  const closing = await observeClose(form);
  await click("Cancel", form);
  await click("Discard changes", dialog("Unsaved changes"));
  await form.waitFor({ state: "hidden" });
  assert.deepEqual(await closing.jsonValue(), { closePending: true, guarded: false });
  assert.equal(await guarded(page), false);
});
