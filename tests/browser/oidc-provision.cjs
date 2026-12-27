const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture, binary } = require("../fixtures/oidc-provision.cjs");
const { browserType } = require("./fixture-engine.cjs");

for (const go of [false, true])
  test(
    (go ? "Go" : "Node.js") +
      " identity setup downloads a blank template, reviews a private host profile and verifies installation",
    { skip: go && !binary, timeout: 90000 },
    async (t) => {
      const env = { ...process.env };
      delete env.KIMEPOP_GUI_OIDC_DIR;
      const { gui, safe, run, source, installed, stage, values } = await fixture(t, go);
      const browser = await browserType.launch({ env });
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 920 },
        reducedMotion: "reduce",
        colorScheme: "light",
        acceptDownloads: true,
      });
      if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
      const issues = [],
        requests = [],
        responses = [];
      page.on("pageerror", (e) => issues.push(e.name));
      const visit = () => page.goto(gui.origin + "/?view=users#project=" + gui.session);
      const dialog = page.getByRole("dialog", { name: "OpenID Connect", exact: true });
      const button = (name, scope = dialog) => scope.getByRole("button", { name, exact: true }).first();
      const shot = async (suffix) => {
        assert.ok(
          await dialog.evaluate((el) =>
            [el, ...el.querySelectorAll(".body,ol,li,footer,button")].every(
              (n) => n.scrollWidth <= n.clientWidth + 1,
            ),
          ),
        );
        safe(await dialog.textContent());
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              process.env.KP_EVIDENCE,
              "profile-" + (go ? "go" : "node") + "-" + suffix + ".png",
            ),
          });
        if (process.env.KP_AXE)
          assert.deepEqual(
            await page.evaluate(async () =>
              (
                await axe.run("dialog[open]", { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] })
              ).violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
            ),
            [],
          );
      };
      page.setDefaultTimeout(7000);
      let discard = !go;
      await page.route("**/oidc-profile", async (route) => {
        if (!route.request().postData()) return route.continue();
        const data = route.request().postDataJSON();
        requests.push(data);
        const response = await route.fetch();
        responses.push(await response.text());
        if (data.action === "apply" && discard) {
          discard = false;
          return route.abort();
        }
        await route.fulfill({ response });
      });
      await visit();
      const setup = button("Set up OpenID Connect", page);
      await setup.press("Enter");
      const prepare = dialog.locator("summary").filter({ hasText: "Prepare a profile for review" });
      await prepare.press("Enter");
      await dialog.getByText(/Create a private pending folder/).waitFor();
      assert.equal(await prepare.locator('svg[aria-hidden="true"]').count(), 1);
      assert.equal(await prepare.evaluate((n) => getComputedStyle(n).listStyleType), "none");
      await prepare.press("Space");
      assert.equal(await prepare.evaluate((n) => n.closest("details").open), false);
      await button("Download blank template").waitFor({ timeout: 2800 });
      const [file] = await Promise.all([
        page.waitForEvent("download", { timeout: 11000 }),
        button("Download blank template").click(),
      ]);
      assert.equal(file.suggestedFilename(), "inventory-oidc-template.json");
      assert.deepEqual(JSON.parse(fs.readFileSync(await file.path(), "utf8")), JSON.parse(run("--template")));
      require("../../scripts/acceptance/control-receipt.cjs").confirm("oidc-template");
      await button("Check local profile").press("Enter");
      await dialog
        .getByText(/ready for review/i)
        .first()
        .waitFor();
      await button("Review staged profile").click();
      await dialog.getByText("item:read", { exact: true }).waitFor();
      assert.match(await dialog.innerText(), /2 permissions/);
      assert.ok(!fs.existsSync(installed));
      await shot("review-1440");
      await button("Back to setup").click();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.ok(await setup.evaluate((el) => el === document.activeElement));
      await page.setViewportSize({ width: 768, height: 840 });
      await page.emulateMedia({ colorScheme: "dark" });
      await setup.click();
      await button("Review staged profile").press("Enter");
      await dialog.getByText("item:create", { exact: true }).waitFor();
      if (go) {
        fs.unlinkSync(source);
        stage({ ...values, KIMEPOP_OIDC_PERMISSIONS: "item:read" });
        await button("Install profile").click();
        await dialog
          .getByText(/Profile changed/i)
          .first()
          .waitFor();
        assert.ok(!fs.existsSync(installed));
        await shot("changed-768");
        await button("Back to setup").click();
        await button("Review staged profile").click();
        await dialog.getByText("item:read", { exact: true }).waitFor();
        assert.equal(await dialog.getByText("item:create", { exact: true }).count(), 0);
      }
      await page.setViewportSize({ width: 320, height: 640 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await button("Install profile").focus();
      await shot("review-320");
      assert.ok(
        await dialog.evaluate((el) => {
          const top = el.querySelector("header").getBoundingClientRect();
          const bottom = el.querySelector("footer").getBoundingClientRect();
          return top.top >= 0 && top.bottom < bottom.top && bottom.bottom <= innerHeight + 1;
        }),
        "Keep the service title and confirmation actions visible at 320 CSS px with doubled text",
      );
      await dialog.locator(".body").focus();
      await page.keyboard.press("End");
      await page.waitForFunction(() => document.querySelector("dialog[open] .body").scrollTop > 1);
      await button("Install profile").focus();
      await page.keyboard.press("Enter");
      if (!go) {
        await dialog.getByText("Outcome unknown", { exact: true }).waitFor();
        await shot("unknown-320");
        assert.ok(fs.existsSync(installed));
        await page.reload();
        await button("Check provider status", page).press("Enter");
        await button("Check status").click();
      }
      await dialog.getByText("Profile installed", { exact: true }).waitFor();
      assert.equal(requests.filter((r) => r.action === "apply").length, go ? 2 : 1);
      assert.match(run("--check"), /profile is valid/);
      const saved = await gui.request("/settings", { action: "read" });
      assert.deepEqual(saved.oidcAccess.selected, []);
      if (browserType.name() === "chromium") await page.emulateMedia({ forcedColors: "active" });
      await shot("installed");
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.setViewportSize({ width: 1250, height: 845 });
      await button("Open environment").click();
      await page.getByRole("checkbox", { name: "item:read", exact: true }).waitFor();
      safe([
        requests,
        responses,
        await page.evaluate(() => [JSON.stringify(localStorage), JSON.stringify(sessionStorage)]),
      ]);
      assert.deepEqual(issues, []);
    },
  );
