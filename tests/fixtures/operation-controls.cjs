const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("../browser/fixture-engine.cjs");
const { lab, go, button } = require("./release-lab.cjs");

// The service, project host, records and operation ledger are real. Only the
// system clipboard is isolated so this test never overwrites the user's text.
async function controls(t, ctx) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(13000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.name));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(value) {
          window.__copied = value;
        },
      },
    });
  });
  const copied = async (trigger, value) => {
    assert.ok(typeof value === "string" && value);
    await page.evaluate(() => {
      window.__copied = undefined;
    });
    await trigger.press("Enter");
    await page.waitForFunction(() => typeof window.__copied === "string");
    assert.equal(
      (await page.evaluate(() => window.__copied)) === value,
      true,
      "The copied text belongs to the selected item",
    );
  };
  const dialog = page.locator("dialog[open]").last();
  const press = (name, scope = page) => button(scope, name).press("Enter");
  const close = async () => {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  };
  const requestFor = (request, action, endpoint = "/operations") =>
    request.url() === ctx.origin + endpoint &&
    request.method() === "POST" &&
    request.postDataJSON().action === action;
  const observe = async (action, activate, endpoint) => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => requestFor(r.request(), action, endpoint)),
      activate(),
    ]);
    assert.equal(response.status(), 200, action + " succeeded");
    return response.request().postDataJSON();
  };
  // Simulate a network failure for a single read, never fake a successful
  // response. The recovery action has to reach the real server.
  const dropRead = async (action, endpoint = "/operations") => {
    const url = ctx.origin + endpoint;
    let missed = 0;
    async function failure(route) {
      if (!requestFor(route.request(), action, endpoint) || missed) return route.fallback();
      missed++;
      await route.abort("failed");
    }
    await page.route(url, failure);
    return async () => {
      await page.unroute(url, failure);
      assert.equal(missed, 1);
    };
  };
  const shot = async (label) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "operator-" + label + ".png") });
  };
  const session = ctx.session || (await ctx.pick());
  const open = async (view, ready) => {
    await page.goto(ctx.origin + "/?view=" + view + "#project=" + session);
    if (ready) await button(page, ready).waitFor();
  };
  const enter = async (name, view, scope = page) => {
    await press(name, scope);
    await page.waitForURL((u) => u.searchParams.get("view") === view);
    assert.ok(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("project") === session);
  };
  return { page, dialog, errors, copied, observe, dropRead, requestFor, open, enter, press, close, shot };
}
module.exports = { controls, lab, go, button };
