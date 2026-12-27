const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { bookshop, go } = require("../fixtures/offline-rollback.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime + " reviews a snapshot-only baseline and a reversible offline plan without live reads or writes",
    {
      skip: runtime === "go" && !go,
      timeout: 135000,
    },
    async (t) => {
      const evidence = process.env.KP_EVIDENCE;
      const ctx = await bookshop(t, runtime);
      ctx.create("initial");
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 924 },
        colorScheme: "light",
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(12000);
      const errors = [],
        calls = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("request", (r) => {
        const route = new URL(r.url()).pathname;
        if (r.method() === "POST" && route.startsWith("/fields/")) calls.push([route, r.postDataJSON()]);
      });
      const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
      const offline = button("Offline rollback plan");
      const live = button("Plan rollback");
      const dialog = page.locator("dialog[open]").last();
      const done = button("Done", dialog);
      const open = async () => {
        await page.goto(ctx.server.origin + "/?view=migrations#project=" + (await ctx.server.open()));
        await live.waitFor();
        await offline.waitFor();
      };
      async function screenshot(name) {
        assert.ok(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth + 1 &&
              Array.from(
                document.querySelectorAll(
                  "dialog[open],dialog[open] .body,dialog[open] footer,dialog[open] button",
                ),
              ).every((e) => e.scrollWidth <= e.clientWidth + 1),
          ),
        );
        if (evidence)
          await page.screenshot({
            path: path.join(evidence, runtime + "-offline-rollback-" + name + ".png"),
          });
      }
      async function confirmReadOnly() {
        await dialog.getByRole("heading", { name: "Offline rollback plan", exact: true }).waitFor();
        await done.waitFor();
        assert.match(await dialog.innerText(), /bookshop/);
        assert.match(await dialog.innerText(), /No database was checked/i);
        for (const name of [
          "Create revision file",
          "Roll back revision",
          "Review rollback",
          "Apply revision",
        ])
          assert.equal(await button(name, dialog).count(), 0);
      }
      const retained = new Set();
      retained.add((await ctx.project()).revision);
      await open();
      await offline.focus();
      await offline.press("Enter");
      await confirmReadOnly();
      assert.match(await dialog.innerText(), /000001-initial\.json/);
      assert.match(await dialog.innerText(), /snapshot/i);
      await screenshot("snapshot");
      await page.keyboard.press("Escape");
      await offline.waitFor();
      assert.ok(await offline.evaluate((e) => document.activeElement === e));
      ctx.addLabel();
      ctx.create("labels");
      const revisions = ctx.revisions();
      retained.add((await ctx.project()).revision);
      await offline.click();
      await dialog.getByRole("alert").waitFor();
      assert.match(await dialog.innerText(), /changed|reopen/i);
      assert.equal(await button("Review rollback", dialog).count(), 0);
      await screenshot("changed");
      await page.keyboard.press("Escape");
      // The project was regenerated externally. Open the new session from
      // a fresh document, not a fragment-only navigation in the previous one.
      await page.goto("about:blank");
      await open();
      const resize = async (width) => {
        await page.setViewportSize({ width, height: width === 320 ? 630 : 896 });
        await page.emulateMedia({ colorScheme: width === 768 ? "dark" : "light", forcedColors: "none" });
        await page.evaluate(
          (n) => (document.documentElement.style.fontSize = n === 320 ? "200%" : ""),
          width,
        );
      };
      for (const width of [1440, 768, 320]) {
        await resize(width);
        await offline.scrollIntoViewIfNeeded();
        await screenshot("entry-" + width);
        assert.ok(
          await offline.evaluate((element) => {
            const buttons = Array.from(element.closest(".data-row").querySelectorAll("button"));
            return (
              buttons.length === 2 &&
              buttons.every(
                (b) =>
                  b.offsetHeight === element.offsetHeight &&
                  Math.abs(b.offsetWidth - element.offsetWidth) <= 1 &&
                  b.scrollWidth <= b.clientWidth + 1,
              )
            );
          }),
        );
        await offline.click();
        await confirmReadOnly();
        const list = dialog.getByRole("list", { name: "Affected items" });
        const field = list.locator("li[data-index]").filter({ hasText: "book.label" });
        await field.first().waitFor();
        assert.match(await dialog.innerText(), /000002-labels\.json/);
        const options = dialog.locator(".operation-options");
        // The Go fixture also has a declared index. The single Node operation
        // should expand immediately without rendering a filter for one item.
        const indexed = runtime === "go";
        assert.equal(await list.locator("li[data-index]").count(), indexed ? 2 : 1);
        if (indexed) {
          assert.equal(await options.evaluate((e) => e.open), false, "Short plans start with changes in view");
        } else {
          assert.equal(await options.count(), 0);
          assert.ok(await field.locator("details").evaluate((e) => e.open));
        }
        await screenshot("plan-" + width);
        if (width === 1440) {
          await dialog.locator(".revision-safety summary").press("Enter");
          assert.match(
            await dialog.innerText(),
            indexed ? /Restore the source for 000001-initial\.json/ : /Restore the source for the previous revision/,
          );
          const query = dialog.getByRole("searchbox", { name: "Search operations" });
          if (indexed) {
            await options.locator("summary").press("Enter");
            await query.fill("book.label");
          } else assert.equal(await query.count(), 0);
          assert.equal(await list.locator("li[data-index]").count(), 1);
          const item = field.first();
          if (!(await item.locator("details").evaluate((e) => e.open)))
            await item.locator("summary").press("Enter");
          const link = button("Open book", item);
          await link.press("Enter");
          await page.waitForURL((u) => u.searchParams.get("module") === "book");
          assert.equal(await page.locator("dialog[open]").count(), 0);
          await page.goBack();
          await page.waitForURL((u) => u.searchParams.get("view") === "migrations");
          await confirmReadOnly();
          assert.ok(await link.evaluate((e) => document.activeElement === e));
          assert.ok(await dialog.locator(".revision-safety").evaluate((e) => e.open));
          if (indexed) {
            assert.equal(await query.inputValue(), "book.label");
            assert.ok(await options.evaluate((e) => e.open));
            await button("Clear filters", dialog).press("Enter");
            assert.equal(await list.locator("li[data-index]").count(), 2);
          } else assert.equal(await button("Clear filters", dialog).count(), 0);
        }
        if (width === 320) {
          await page.emulateMedia({ forcedColors: "active" });
          await done.scrollIntoViewIfNeeded();
          await screenshot("forced");
        }
        await done.press("Enter");
        await page.locator("dialog[open]").waitFor({ state: "hidden" });
      }
      assert.deepEqual(ctx.revisions(), revisions);
      assert.ok(ctx.databaseAbsent());
      assert.equal(calls.length, 6);
      for (const [route, d] of calls) {
        assert.equal(route, "/fields/revision");
        assert.ok(retained.has(d.revision));
        assert.deepEqual(d, { revision: d.revision, wholeProject: true, offlineRollback: true });
      }
      assert.deepEqual(errors, []);
    },
  );
