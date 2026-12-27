const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const gui = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");
const fixture = require("../fixtures/node-tenant-operation.cjs");

for (const action of ["export", "import"]) {
  test(
    "Node tenant " + action + " names the offline scope and checks a lost response after reload",
    {
      timeout: 160000,
    },
    async (t) => {
      const f = await fixture(t);
      const restore = action === "import";
      if (restore) await f.source.commit((await f.source.review()).id);
      const current = restore ? await f.receiver() : f.source;
      let other;
      if (!restore) {
        const input = {
          tenant: "south",
          purpose: "claims",
          revision: current.workspace.read().revision,
          secret: require("node:crypto").randomBytes(40).toString("base64url"),
        };
        const tenants = current.workspace.tenants;
        other = await tenants.handle({ action: "review", ...input });
        assert.equal(
          (
            await tenants.handle({
              action: "commit",
              ...input,
              id: other.id,
              confirmed: true,
            })
          ).status,
          "complete",
        );
      }
      const db = current.destination || current.db;
      const host = await gui({ port: "0", chooseFolder: async () => current.root });
      t.after(() => host.close());
      const origin = "http://127.0.0.1:" + host.address().port;
      const env = { ...f.env };
      delete env.KIMEPOP_GUI_TENANT_OPERATIONS;
      if (f.original.CFFIXED_USER_HOME) env.CFFIXED_USER_HOME = f.original.CFFIXED_USER_HOME;
      const browser = await browserType.launch({ env });
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(16000);
      const errors = [],
        confirmations = [],
        unsent = [],
        withdrawals = [],
        recovery = [],
        lookups = [];
      page.on("pageerror", (error) => errors.push(error.name));
      const button = (name, area = page) => area.getByRole("button", { name, exact: true }).first();
      const dialog = page.locator("dialog[open]");
      const review = button("Review " + action);
      const verb = restore ? "Import" : "Export";
      const confirm = button(verb + " tenant", dialog);
      const shot = async (label) => {
        if (f.original.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(f.original.KP_EVIDENCE, "node-tenant-" + action + "-" + label + ".png"),
          });
      };
      await page.route("**/database", async (route) => {
        const body = route.request().postDataJSON();
        if (body.action !== "tenant-operations") return route.continue();
        f.publicOnly(body);
        if (body.operation === "status" && body.id === unsent[0]) {
          recovery.push(body.id);
          return route.continue();
        }
        if (body.operation === "cancel" && body.id === unsent[0]) {
          withdrawals.push(body.id);
          if (!restore) return route.continue();
          const response = await route.fetch({ maxRetries: 0 });
          assert.equal(response.status(), 200);
          assert.equal((await response.json()).status, "cancelled");
          return route.abort(); // The withdrawal reached the host. Its response did not.
        }
        if (body.operation === "status") lookups.push(body.id);
        if (body.operation !== "commit") return route.continue();
        assert.deepEqual(Object.keys(body).sort(), ["action", "confirmed", "id", "operation"]);
        if (!unsent.length) {
          unsent.push(body.id);
          return route.abort(); // No fetch. This confirmation never reached the host.
        }
        confirmations.push(body.id);
        const result = await route.fetch();
        f.publicOnly(await result.text());
        assert.equal(result.status(), 200);
        await route.abort(); // The API committed. Only the HTTP response was lost.
      });
      await page.goto(origin);
      await button("Open project").click();
      await button("Choose folder…").click();
      await button("Review changes").waitFor();
      await page.goto(origin + "/?view=tenants" + new URL(page.url()).hash);
      await button("Open north").waitFor();
      const setup = page.locator("summary").filter({ hasText: "Offline tenant transfers" });
      await setup.waitFor();
      await shot("directory");
      await setup.focus();
      await page.keyboard.press("Enter");
      const help = page.getByText(/KIMEPOP_GUI_TENANT_OPERATIONS/);
      await help.waitFor();
      assert.equal(await setup.locator("svg[aria-hidden=true]").count(), 1);
      if (other) {
        await page.setViewportSize({ width: 320, height: 600 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        const pick = page.getByRole("button", { name: /^Find a deployment ID/ });
        await pick.focus();
        await pick.press("Enter");
        const list = page.getByRole("listbox");
        await list.waitFor();
        const bounds = await list.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 321);
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "hidden" });
        assert.ok(await pick.evaluate((el) => el === document.activeElement));
        await pick.click();
        await page.getByRole("option", { name: /south/ }).click();
        await button("Copy " + other.id).waitFor();
        await shot("lookup");
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "";
        });
      } else await button("Copy " + current.info.id).waitFor();
      await setup.press("Space");
      await help.waitFor({ state: "hidden" });
      await review.focus();
      await review.press("Enter");
      await confirm.waitFor();
      const text = await dialog.innerText();
      f.publicOnly(text);
      assert.ok(!text.includes("south"), "ID lookup must never replace the approved tenant");
      for (const label of [
        "Node.js",
        "north",
        "orders",
        "registry",
        "service.db",
        "north.kpt",
        "Records",
        "Audit entries",
      ])
        assert.ok(text.includes(label), "Missing review detail " + label);
      if (restore)
        for (const word of ["offline.db", "offline", f.digest(f.archive)]) assert.ok(text.includes(word));
      for (const [width, dark, forced] of [
        [1440, false, false],
        [768, true, false],
        [768, false, true],
        [320, true, false],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 600 : 900 });
        await page.evaluate(
          (size) => {
            document.documentElement.style.fontSize = size;
          },
          width === 320 ? "200%" : "",
        );
        await page.emulateMedia({
          colorScheme: dark ? "dark" : "light",
          forcedColors: forced ? "active" : "none",
        });
        await dialog.getByRole("region", { name: "Review details" }).focus();
        await page.keyboard.press("End");
        await confirm.focus();
        await confirm.click({ trial: true });
        const checks = await dialog.evaluate((node) => {
          const style = getComputedStyle(node);
          const body = node.querySelector(".body");
          const box = (item) => item.getBoundingClientRect();
          const [cancel, save] = [...node.querySelectorAll("footer button")].map(box);
          return {
            outline:
              new Set(["Top", "Bottom", "Left", "Right"].map((side) => style["border" + side + "Width"]))
                .size === 1,
            reflow: [document.documentElement, node, body].every(
              (el) => el.scrollWidth <= el.clientWidth + 1,
            ),
            aligned: Math.abs(save.top - cancel.top) > 1 || Math.abs(save.height - cancel.height) < 1,
            visible:
              box(body).height >= 60 &&
              save.left >= 0 &&
              save.right <= innerWidth &&
              save.bottom <= innerHeight,
            reduce: matchMedia("(prefers-reduced-motion: reduce)").matches,
          };
        });
        for (const [key, passed] of Object.entries(checks)) assert.ok(passed, key + " at " + width);
        await shot(width + (forced ? "-forced" : ""));
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await review.evaluate((el) => document.activeElement === el));
      assert.equal(confirmations.length, 0);
      assert.equal(await f.count(db), 0);
      assert.equal(fs.existsSync(f.archive), restore);
      assert.ok(
        await review.evaluate((el) => {
          const panel = el.closest("section");
          return panel.scrollWidth <= panel.clientWidth + 1;
        }),
      );
      await review.click();
      await confirm.click();
      await button("Check status").waitFor();
      await page.addInitScript(() => {
        const enlarge = () => {
          document.documentElement.style.fontSize = "200%";
        };
        if (document.documentElement) enlarge();
        else document.addEventListener("DOMContentLoaded", enlarge, { once: true });
      });
      await page.reload();
      await button("Check status").click();
      const withdraw = button("Withdraw request");
      await withdraw.waitFor();
      assert.deepEqual(recovery, unsent);
      assert.equal(unsent.length, 1);
      assert.equal(confirmations.length, 0);
      await withdraw.press("Enter");
      await button("Withdraw request", dialog).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await withdraw.evaluate((el) => document.activeElement === el));
      assert.equal(withdrawals.length, 0);
      await withdraw.click();
      await button("Withdraw request", dialog).click();
      if (restore) {
        await button("Check status").waitFor();
        await page.reload();
        await button("Check status").click();
      }
      await page.getByText("Request withdrawn. No changes were recorded.", { exact: true }).waitFor();
      assert.equal(recovery.length, restore ? 2 : 1);
      assert.deepEqual(withdrawals, unsent);
      assert.equal(confirmations.length, 0);
      assert.equal(await f.count(db), 0);
      assert.equal(fs.existsSync(f.archive), restore);
      await shot("withdrawn");
      await button("Review again").click();
      await review.click();
      await confirm.click();
      await button("Check status").waitFor();
      await page.reload();
      await button("Check status").click();
      const success = page.getByText(verb + " complete", { exact: true });
      await success.waitFor();
      assert.deepEqual(lookups, confirmations);
      assert.equal(confirmations.length, 1);
      assert.notEqual(confirmations[0], unsent[0]);
      assert.equal(await f.count(db), 1);
      assert.ok((await page.locator("main").innerText()).includes(f.digest(f.archive)));
      await shot("receipt");
      await page.reload();
      await success.waitFor();
      assert.equal(await review.count(), 0);
      assert.equal(confirmations.length, 1);
      f.publicOnly(
        await page.evaluate(() => JSON.stringify([document.body.innerText, localStorage, sessionStorage])),
      );
      if (restore) {
        assert.deepEqual(await f.rows(db), await f.rows(f.source.db));
        assert.equal(await f.count(current.db), 0);
      }
      assert.deepEqual(errors, []);
    },
  );
}
