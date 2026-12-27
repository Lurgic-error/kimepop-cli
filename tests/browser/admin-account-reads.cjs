const assert = require("node:assert/strict");
const test = require("node:test");
const holdDirectory = require("./fixture-held-list.cjs");
const fixture = require("./fixture-account.cjs");

for (const runtime of ["go", "node"]) {
  test(runtime + " opens My account while a directory read is in flight", { timeout: 120000 }, async (t) => {
    if (process.env.KP_TEST_GO_MFA_DRIVER) throw Error("Use only isolated SQLite fixtures.");
    process.env.KP_ACCOUNT_SQL = "sqlite";
    await fixture(t, runtime === "node", async ({ config, page, click, email, errors, post }) => {
      const reads = [];
      page.on("response", (response) => {
        if (!response.url().endsWith("/admin")) return;
        const { action } = response.request().postDataJSON();
        if (["me", "security"].includes(action)) reads.push([action, response.status()]);
      });
      const drawer = page.getByRole("dialog", { name: "My account", exact: true });
      const opener = page.getByRole("button", { name: "My account", exact: true });
      // A signed-out user can still inspect the design's permission registry.
      const directory = page.locator(".adm-main table").filter({ hasText: email });
      await directory.waitFor();
      for (const cancel of [false, true]) {
        await holdDirectory(page, config.host, async (release) => {
          // A reload can request the credential receipt log while the users
          // screen is still loading. Reads stay scoped to the same workspace.
          const activity = await post("admin", "activity");
          assert.ok(Array.isArray(activity.events), "The running directory read hid credential receipts.");
          assert.equal((await post("admin", "logout-all")).error, 409);
          await opener.press("Enter");
          await drawer.or(page.locator(".adm-notice [role=alert]")).first().waitFor();
          assert.equal(await drawer.isVisible(), true, "The profile request collided with the directory");
          await drawer.getByRole("status").waitFor();
          assert.equal((await post("admin", "logout")).error, 409, "Concurrent writes stay locked");
          if (cancel) {
            await page.keyboard.press("Escape");
            await drawer.waitFor({ state: "hidden" });
            assert.ok(await opener.evaluate((el) => document.activeElement === el));
          }
          release();
          await directory.waitFor();
          if (!cancel) {
            await click("Manage sessions");
            await page.getByRole("heading", { name: /Sign-in history/ }).waitFor();
            await click("Done");
          }
          assert.equal((await post("admin", "describe")).authenticated, true);
          assert.equal(await drawer.count(), 0);
          assert.deepEqual(reads, [
            ["me", 200],
            ["security", 200],
          ]);
        });
      }
      for (const [action, title] of [
        ["refresh", "Refresh session"],
        ["logout", "Sign out"],
      ]) {
        const observed = [];
        const capture = (r) => {
          if (r.url().endsWith("/admin") && r.request().postDataJSON()?.action === action)
            observed.push(r.status());
        };
        page.on("response", capture);
        await holdDirectory(page, config.host, async (release) => {
          const control = page.getByRole("button", { name: title, exact: true });
          await control.press("Enter");
          assert.ok(await control.isDisabled(), "Keep just one credential change pending");
          assert.ok(await page.getByRole("button", { name: "Sign out", exact: true }).isDisabled());
          assert.ok(await page.getByRole("button", { name: "Refresh session", exact: true }).isDisabled());
          assert.equal((await post("admin", "describe")).authenticated, true);
          assert.deepEqual(observed, []);
          release();
          if (action === "refresh") {
            await page.getByRole("button", { name: "Sign out", disabled: false, exact: true }).waitFor();
            await directory.waitFor();
          } else {
            await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
            await page.getByRole("region", { name: "Permission registry", exact: true }).waitFor();
            assert.equal(await directory.count(), 0);
          }
          assert.deepEqual(observed, [200]);
          assert.equal((await post("admin", "describe")).authenticated, action !== "logout");
        });
        page.off("response", capture);
      }
      assert.deepEqual(errors, []);
    });
  });
}
