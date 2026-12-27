const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { unzipSync } = require("fflate");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
for (const runtime of ["go", "node"])
  test(
    runtime + " draws an optional parent on one module, keeps it through undo, reload and archive generation",
    async (t) => {
      const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-relationship-ui-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const project = path.join(dir, "directory");
      const server = await host({ port: "0", chooseFolder: async () => project });
      t.after(() => server.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const { starter, projectModel } = await import("../../gui/web/design.mjs");
      const d = starter();
      d.name = "directory";
      d.runtime = runtime;
      d.database = d.nodeDatabase = "sqlite";
      d.modules = [d.modules[1]];
      d.architecture = projectModel.architectureFor(d);
      await page.addInitScript((s) => {
        if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", s);
      }, JSON.stringify(d));
      const origin = "http://127.0.0.1:" + server.address().port;
      await page.goto(origin + "/?view=schema");
      const btn = (name, scope = page) => scope.getByRole("button", { name, exact: true });
      const dialog = page.getByRole("dialog", { name: "Add relationship" });
      const add = btn("Add relationship");
      await add.waitFor();
      assert.equal(await add.isEnabled(), true);
      await add.press("Enter");
      await btn("To module · category · This module", dialog).waitFor();
      await dialog.getByText(/parent.*optional|optional.*parent/i).waitFor();
      const suggestion = btn("Suggest field name", dialog);
      await suggestion.click();
      assert.equal(await dialog.getByLabel("Field name", { exact: true }).inputValue(), "parentCategoryId");
      assert.ok(await dialog.getByRole("checkbox", { name: "One to one" }).isDisabled());
      const depth = dialog.getByLabel("Maximum parent links", { exact: true });
      assert.equal(await depth.inputValue(), "");
      const hint = await depth.getAttribute("aria-describedby");
      assert.ok(hint && (await page.locator("#" + hint).isVisible()));
      await depth.fill("65");
      await btn("Add relationship", dialog).click();
      await dialog.getByRole("alert").filter({ hasText: /depth/i }).waitFor();
      assert.equal(await depth.getAttribute("aria-invalid"), "true");
      assert.equal(await depth.evaluate((n) => n === document.activeElement), true);
      assert.equal((await depth.getAttribute("aria-describedby")).split(" ").length, 2);
      assert.equal(await dialog.getByLabel("Field name", { exact: true }).inputValue(), "parentCategoryId");
      await depth.fill("2");
      await dialog.getByRole("alert").filter({ hasText: /depth/i }).waitFor({ state: "hidden" });
      assert.equal(await depth.getAttribute("aria-describedby"), hint);
      assert.equal(await depth.getAttribute("aria-invalid"), null);
      const checkSize = async (popup, trigger) => {
        await trigger.evaluate((n) => n.scrollIntoView({ block: "center" }));
        const size = await popup.evaluate((n) => {
          const box = (x) => x.getBoundingClientRect(),
            body = n.querySelector(".body");
          const borders = getComputedStyle(n);
          return {
            inside:
              box(n).left >= 0 &&
              box(n).right <= innerWidth + 1 &&
              box(n).top >= 0 &&
              box(n).bottom <= innerHeight + 1,
            widths: [
              borders.borderTopWidth,
              borders.borderRightWidth,
              borders.borderBottomWidth,
              borders.borderLeftWidth,
            ],
            width: body.scrollWidth - body.clientWidth,
            footer: [...n.querySelectorAll("footer button")].map((b) => box(b).height),
          };
        });
        assert.ok(size.inside && size.width <= 1, JSON.stringify(size));
        assert.equal(new Set(size.widths).size, 1);
        assert.equal(new Set(size.footer).size, 1);
        assert.ok(
          await trigger.evaluate((n) => {
            const r = n.getBoundingClientRect(),
              b = n.closest(".body").getBoundingClientRect();
            return r.top >= b.top - 1 && r.bottom <= b.bottom + 1;
          }),
        );
      };
      await checkSize(dialog, depth);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, runtime + "-hierarchy-dialog.png"),
        });
      await btn("Add relationship", dialog).click();
      const field = btn("Configure category.parentCategoryId");
      await field.waitFor();
      const diagram = page.locator(".diagram");
      const link = diagram.locator("svg.connections path[data-link]").first();
      await link.waitFor({ state: "attached" });
      const curve = await link.evaluate((p) => ({ w: p.getBBox().width, h: p.getBBox().height }));
      assert.ok(curve.w > 4 && curve.h > 4, "Self-reference must visibly loop to the same module.");
      await btn("Undo").click();
      await field.waitFor({ state: "detached" });
      await btn("Redo").click();
      await field.waitFor();
      await page.reload();
      await field.waitFor();
      await field.press("Enter");
      const settings = page.getByRole("dialog", { name: "Field settings" });
      const current = settings.getByLabel("Maximum parent links", { exact: true });
      assert.equal(await current.inputValue(), "2");
      await page.setViewportSize({ width: 320, height: 820 });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await current.focus();
      await current.fill("3.5");
      await settings.getByRole("alert").filter({ hasText: /depth/i }).waitFor();
      await btn("Apply settings", settings).click();
      assert.ok(await current.evaluate((n) => n === document.activeElement));
      await current.fill("3");
      await checkSize(settings, current);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, runtime + "-hierarchy-detail-320.png"),
        });
      await btn("Apply settings", settings).click();
      await settings.waitFor({ state: "detached" });
      for (const [w, size, scheme] of [
        [1440, 100, "light"],
        [768, 100, "dark"],
        [320, 200, "dark"],
      ]) {
        await page.setViewportSize({ width: w, height: 880 });
        await page.emulateMedia({ colorScheme: scheme });
        await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), size);
        await page.waitForTimeout(140);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-category-" + w + "-" + scheme + ".png"),
          });
      }
      await page.goto(origin + "/?view=overview");
      await page.setViewportSize({ width: 1440, height: 920 });
      const download = page.waitForEvent("download", { timeout: 60000 });
      await btn("Generate project").click({timeout:60000});
      const zip = unzipSync(fs.readFileSync(await (await download).path()));
      const name =
        runtime === "go"
          ? "internal/modules/category/category.spec.json"
          : "src/modules/category/category.spec.js";
      const text = Buffer.from(zip["directory/" + name]).toString();
      const spec = JSON.parse(
        runtime === "go" ? text : require("../../gui/source-inspector").staticNodeSpec(text).json,
      );
      assert.equal(spec.fields.parentCategoryId.type, "ref");
      assert.equal(spec.fields.parentCategoryId.to, "category");
      assert.equal(spec.fields.parentCategoryId.hierarchyDepth, 3);
      await page.goto(origin + "/?view=schema");
      await btn("Open category fields").click();
      await btn("Edit module").click();
      await btn("Remove", page.getByRole("dialog")).click();
      const remove = page.getByRole("dialog", { name: "Remove category?" });
      await remove
        .getByText(/parentCategoryId/)
        .first()
        .waitFor();
      await btn("Cancel", remove).click();
      assert.equal(
        await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules.length),
        1,
      );
      for (const [name, bytes] of Object.entries(zip)) {
        const dest = path.resolve(dir, name);
        assert.ok(dest.startsWith(project + path.sep));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, bytes);
      }
      const hooks = path.join(
        project,
        runtime === "go"
          ? "internal/modules/category/hooks.go"
          : "src/modules/category/policies/category.policy.js",
      );
      fs.appendFileSync(hooks, "\n// Local hierarchy review policy.\n");
      const original = fs.readFileSync(hooks);
      const saved = () => fs.readFileSync(path.join(project, name), "utf8");
      await page.goto(origin + "/?view=overview");
      await btn("Open project").click();
      await btn("Choose folder…").click({timeout:60000});
      await btn("Review changes").waitFor({timeout:60000});
      await page.goto(origin + "/?view=schema&module=category" + new URL(page.url()).hash);
      await field.click();
      assert.equal(await current.inputValue(), "3");
      await current.fill("4");
      await btn("Apply settings", settings).press("Enter");
      await btn("Review changes").click({timeout:60000});
      await btn("Apply changes").waitFor({timeout:60000});
      assert.match(saved(), /"hierarchyDepth"\s*:\s*3/);
      assert.deepEqual(fs.readFileSync(hooks), original);
      await btn("Apply changes").click({timeout:60000});
      await btn("Done").click({timeout:60000});
      assert.match(saved(), /"hierarchyDepth"\s*:\s*4/);
      assert.deepEqual(fs.readFileSync(hooks), original);
      await page.reload();
      await btn("Review changes").waitFor({timeout:60000});
      if (new URL(page.url()).searchParams.get("view") !== "schema")
        await page.goto(origin + "/?view=schema&module=category" + new URL(page.url()).hash);
      await field.click();
      assert.equal(await current.inputValue(), "4");
      await page.keyboard.press("Escape");
      await settings.waitFor({ state: "detached" });
      assert.ok(await field.evaluate((n) => n === document.activeElement));
      assert.deepEqual(errors, []);
    },
  );

for (const runtime of ["go", "node"])
  test(
    runtime +
      " creates a required one-to-one relationship, restores the previous choice and generates a unique ref",
    async (t) => {
      const server = await host({ port: "0", chooseFolder: null });
      t.after(() => server.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 768, height: 980 } });
      page.setDefaultTimeout(6500);
      const { starter, projectModel } = await import("../../gui/web/design.mjs");
      const d = starter();
      d.name = "directory";
      d.runtime = runtime;
      d.database = d.nodeDatabase = "sqlite";
      d.modules = d.modules.slice(0, 2);
      d.architecture = projectModel.architectureFor(d);
      await page.addInitScript((s) => {
        if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", s);
      }, JSON.stringify(d));
      const origin = "http://127.0.0.1:" + server.address().port;
      await page.goto(origin + "/?view=schema");
      const btn = (name, scope = page) => scope.getByRole("button", { name, exact: true });
      await btn("Add relationship").click();
      const dialog = page.getByRole("dialog", { name: "Add relationship" });
      const check = (name) => dialog.getByRole("checkbox", { name, exact: true });
      const target = btn("To module · category", dialog);
      await target.waitFor();
      await target.press("Enter");
      await page.getByRole("option", { name: /product.*This module/ }).waitFor();
      assert.equal(await target.locator("svg").count(), 1);
      await page.keyboard.press("Escape");
      assert.ok(await target.evaluate((n) => document.activeElement === n));
      assert.equal(await target.getAttribute("aria-expanded"), "false");
      assert.equal(await dialog.getByLabel("Maximum parent links", { exact: true }).isVisible(), false);
      const unique = check("One to one");
      await btn("To module · category", dialog).click();
      await page.getByRole("option", { name: /product.*This module/ }).click();
      const parentDepth = dialog.getByLabel("Maximum parent links", { exact: true });
      await parentDepth.fill("3");
      await btn("To module · product · This module", dialog).click();
      await page.getByRole("option", { name: "category", exact: true }).click();
      await btn("Suggest field name", dialog).click();
      await btn("Add relationship", dialog).click();
      assert.equal(await parentDepth.inputValue(), "3");
      await dialog
        .getByRole("alert")
        .filter({ hasText: /hierarchy/i })
        .waitFor();
      await parentDepth.fill("");
      await dialog
        .getByRole("alert")
        .filter({ hasText: /hierarchy/i })
        .waitFor({ state: "hidden" });
      await unique.check();
      assert.ok(await check("Array").isDisabled());
      assert.ok(await check("Required").isChecked());
      assert.ok(await check("Required").isDisabled());
      await dialog.getByText(/each target can be used once/i).waitFor();
      await unique.uncheck();
      assert.equal(await check("Required").isChecked(), false);
      await check("Array").check();
      assert.ok(await unique.isDisabled());
      await check("Array").uncheck();
      await check("Required").check();
      await unique.check();
      await unique.uncheck();
      assert.ok(await check("Required").isChecked());
      await unique.check();
      await btn("Suggest field name", dialog).press("Enter");
      if (browserType.name() === "chromium") {
        await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
        assert.ok(await page.evaluate(() => matchMedia("(forced-colors: active)").matches));
        await unique.evaluate((n) => n.scrollIntoView({ block: "center" }));
        // Wait for the existing 120 ms reduced-motion opacity fade to settle
        // after switching the test browser to the system color palette.
        await page.waitForFunction(
          () =>
            [...document.querySelectorAll(".field-settings .box")].every(
              (label) => getComputedStyle(label).opacity === "1",
            ),
          undefined,
          { timeout: 1200 },
        );
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-one-to-one-forced-768.png"),
          });
        const states = await dialog.locator(".rule-flags .box").evaluateAll((labels) =>
          labels.map((label) => {
            const icon = label.querySelector("svg"),
              s = getComputedStyle(icon);
            return {
              checked: label.querySelector("input").checked,
              disabled: label.querySelector("input").disabled,
              labelOpacity: getComputedStyle(label).opacity,
              iconDisplay: s.display,
              ink: s.color,
              fill: s.backgroundColor,
              border: s.borderTopColor,
            };
          }),
        );
        assert.ok(
          states.every((s) => s.labelOpacity === "1"),
          "Disabled checks must retain the requested forced colors.",
        );
        assert.ok(
          states.some((s) => s.checked && s.disabled) && states.some((s) => s.checked && !s.disabled),
        );
        for (const s of states) {
          assert.notEqual(s.iconDisplay, "none");
          if (s.checked) assert.notEqual(s.ink, s.fill);
          else assert.notEqual(s.border, s.fill);
        }
      }
      await btn("Add relationship", dialog).click();
      await btn("Configure product.categoryId").waitFor();
      await page.goto(origin + "/?view=overview");
      const download = page.waitForEvent("download", { timeout: 60000 });
      await btn("Generate project").click({timeout:60000});
      const zip = unzipSync(fs.readFileSync(await (await download).path()));
      const file =
        runtime === "go"
          ? "internal/modules/product/product.spec.json"
          : "src/modules/product/product.spec.js";
      const text = Buffer.from(zip["directory/" + file]).toString();
      const spec = JSON.parse(
        runtime === "go" ? text : require("../../gui/source-inspector").staticNodeSpec(text).json,
      );
      assert.equal(spec.fields.categoryId.to, "category");
      assert.ok(spec.fields.categoryId.unique && spec.fields.categoryId.required);
    },
  );

for (const runtime of ["go", "node"])
  test(
    runtime +
      " designs status and same-parent requirements, controls stale choices and edits a reopened service",
    { timeout: 180000 },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-link-conditions-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const project = path.join(dir, "directory");
      const server = await host({ port: "0", chooseFolder: async () => project });
      t.after(() => server.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(7500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const { starter, field, moduleSpec, projectModel } = await import("../../gui/web/design.mjs");
      const d = starter();
      d.name = "directory";
      d.runtime = runtime;
      d.database = d.nodeDatabase = "sqlite";
      const region = () => ({ ...field("region", "ref"), arg: "region" });
      d.modules = [
        { ...moduleSpec("assignment"), fields: [field("title"), region()] },
        {
          ...moduleSpec("department"),
          fields: [field("title"), region()],
          statuses: ["draft", "active", "review"],
        },
        { ...moduleSpec("region"), fields: [field("title")] },
      ];
      d.architecture = projectModel.architectureFor(d);
      await page.addInitScript((s) => {
        if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", s);
      }, JSON.stringify(d));
      const origin = "http://127.0.0.1:" + server.address().port;
      const btn = (name, scope = page) => scope.getByRole("button", { name, exact: true });
      const option = (name) => page.getByRole("option", { name, exact: true });
      const popup = page.getByRole("dialog", { name: "Add relationship" });
      const settings = page.getByRole("dialog", { name: "Field settings" });
      const fieldRow = btn("Configure assignment.department");
      const status = (scope) => scope.getByRole("button", { name: /^Allowed statuses · / });
      const match = (scope) => scope.getByRole("button", { name: /^Match field · / });
      const current = () =>
        page.evaluate(
          () =>
            JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].fields.find(
              (f) => f.name === "department",
            )?.options,
        );
      await page.goto(origin + "/?view=schema&module=assignment");
      await btn("Add relationship").press("Enter");
      await popup.getByLabel("Field name", { exact: true }).fill("department");
      await btn("To module · department", popup).waitFor();
      const trigger = btn("Link requirements", popup);
      await trigger.waitFor();
      assert.equal(await trigger.getAttribute("aria-expanded"), "false");
      await trigger.press("Enter");
      assert.equal(await trigger.getAttribute("aria-expanded"), "true");
      await status(popup).press("Enter");
      await option("active").waitFor();
      await page.keyboard.press("Escape");
      assert.ok(await status(popup).evaluate((n) => n === document.activeElement));
      assert.equal(await status(popup).locator("svg").count(), 1);
      await status(popup).click();
      await option("active").click();
      await status(popup).click();
      await option("review").click();
      await match(popup).press("Enter");
      await option("region").press("Enter");
      await btn("To module · department", popup).click();
      await option("region").click();
      await btn("Add relationship", popup).click();
      await popup
        .getByRole("alert")
        .filter({ hasText: /status/i })
        .waitFor();
      assert.ok(
        await popup
          .locator('[aria-invalid="true"]')
          .first()
          .evaluate((n) => n === document.activeElement),
      );
      await btn("To module · region", popup).click();
      await option("department").click();
      await popup
        .getByRole("alert")
        .filter({ hasText: /status/i })
        .waitFor({ state: "hidden" });
      await btn("Remove allowed status active", popup).waitFor();
      await btn("Match field · region", popup).waitFor();
      await btn("Add relationship", popup).click();
      await fieldRow.waitFor();
      const expected = { status: ["active", "review"], within: "region" };
      assert.deepEqual(await current(), expected);
      await btn("Undo").click();
      assert.equal(await current(), undefined);
      await btn("Redo").click();
      await fieldRow.click();
      await btn("Remove allowed status review", settings).waitFor();
      // Replacing one status with another retains the same count. Collapsing
      // the optional section must not lose the dirty-form guard.
      await btn("Remove allowed status review", settings).click();
      await status(settings).click();
      await option("draft").click();
      await btn("Link requirements", settings).click();
      await page.keyboard.press("Escape");
      await btn("Keep editing").click();
      await btn("Link requirements", settings).click();
      await btn("Remove allowed status draft", settings).click();
      await status(settings).click();
      await option("review").click();
      assert.deepEqual(await current(), expected);
      for (const [width, size, scheme] of [
        [1440, 100, "light"],
        [768, 100, "dark"],
        [320, 200, "dark"],
      ]) {
        await page.setViewportSize({ width, height: 880 });
        await page.emulateMedia({ colorScheme: scheme });
        await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), size);
        await match(settings).focus();
        if (width === 320)
          await match(settings).evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" }));
        await page.waitForTimeout(180);
        const dimensions = await settings.evaluate((n) => {
          const body = n.querySelector(".body"),
            box = n.getBoundingClientRect();
          const controls = [...n.querySelectorAll(".link-requirements .picker")];
          return {
            count: controls.length,
            heights: controls.map((c) => c.getBoundingClientRect().height),
            overflow: body.scrollWidth - body.clientWidth,
            inside:
              box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1,
          };
        });
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-link-requirements-" + width + ".png"),
          });
        if (width === 320) {
          await status(settings).evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" }));
          await status(settings).press("Enter");
          await option("draft").waitFor();
          await page.keyboard.press("Escape");
          assert.ok(await status(settings).evaluate((n) => document.activeElement === n));
          if (process.env.KP_EVIDENCE)
            await page.screenshot({
              path: path.join(process.env.KP_EVIDENCE, runtime + "-link-statuses-enlarged.png"),
            });
        }
        assert.equal(dimensions.count, 2);
        assert.equal(new Set(dimensions.heights).size, 1, JSON.stringify(dimensions));
        assert.ok(dimensions.inside && dimensions.overflow <= 1, JSON.stringify(dimensions));
        assert.ok(
          await settings.evaluate((n) => Math.abs(n.getBoundingClientRect().right - innerWidth) <= 1),
          "Long relationship forms retain canvas context in a side drawer.",
        );
        if (width === 768 && browserType.name() === "chromium") {
          await page.emulateMedia({ forcedColors: "active" });
          await btn("Remove allowed status active", settings).focus();
          await page.waitForTimeout(130);
          if (process.env.KP_EVIDENCE)
            await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-link-forced.png") });
          await page.emulateMedia({ forcedColors: "none" });
        }
      }
      await page.keyboard.press("Escape");
      await settings.waitFor({ state: "detached" });
      assert.ok(await fieldRow.evaluate((n) => document.activeElement === n));
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      await btn("Open department fields").click();
      await btn("Remove status active").click();
      await page
        .getByText(/assignment\.department.*before removing/i)
        .first()
        .waitFor();
      assert.ok(await btn("Remove status active").isVisible());
      await page.goto(origin + "/?view=overview");
      const download = page.waitForEvent("download", { timeout: 60000 });
      await btn("Generate project").click({timeout:60000});
      const zip = unzipSync(fs.readFileSync(await (await download).path()));
      for (const [name, bytes] of Object.entries(zip)) {
        const dest = path.resolve(dir, name);
        assert.ok(dest.startsWith(project + path.sep));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, bytes);
      }
      const modulePath =
        runtime === "go"
          ? "internal/modules/assignment/assignment.spec.json"
          : "src/modules/assignment/assignment.spec.js";
      const read = () => {
        const raw = fs.readFileSync(path.join(project, modulePath), "utf8");
        return JSON.parse(
          runtime === "go" ? raw : require("../../gui/source-inspector").staticNodeSpec(raw).json,
        ).fields.department;
      };
      assert.deepEqual(read().status, expected.status);
      assert.equal(read().within, "region");
      await btn("Close", page.getByRole("dialog", { name: "Project generated" })).click();
      await btn("Open project").click();
      await btn("Choose folder…").click({timeout:60000});
      await btn("Review changes").waitFor({timeout:60000});
      await page.goto(origin + "/?view=schema&module=assignment" + new URL(page.url()).hash);
      await fieldRow.click();
      await btn("Remove allowed status review", settings).click();
      await match(settings).click();
      await option("No match required").click();
      await btn("Apply settings", settings).press("Enter");
      await btn("Review changes").click({timeout:60000});
      await btn("Apply changes").waitFor({timeout:60000});
      assert.deepEqual(read().status, expected.status);
      assert.equal(read().within, "region");
      await btn("Apply changes").click({timeout:60000});
      await btn("Done").click({timeout:60000});
      assert.deepEqual(read().status, ["active"]);
      assert.equal(read().within, undefined);
      await page.reload();
      await btn("Review changes").waitFor({timeout:60000});
      if (new URL(page.url()).searchParams.get("view") !== "schema")
        await page.goto(origin + "/?view=schema&module=assignment" + new URL(page.url()).hash);
      await fieldRow.click();
      await btn("Remove allowed status active", settings).waitFor();
      await btn("Match field · No match required", settings).waitFor();
      assert.equal(await btn("Remove allowed status review", settings).count(), 0);
      assert.deepEqual(errors, []);
    },
  );
