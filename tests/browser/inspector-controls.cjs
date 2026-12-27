const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { databaseControls, button } = require("../fixtures/database-controls.cjs");
const { assertFieldLabel } = require("../fixtures/inspector-label.cjs");

const focused = (target) => target.evaluate((el) => document.activeElement === el);

async function inspect(t, runtime) {
  const ctx = await databaseControls(t, runtime, { database: "postgres" });
  const { page, app, open, press, errors } = ctx;
  const before = await app.request("/project");
  const writes = [];
  const plans = [];
  page.on("request", (req) => {
    if (req.method() !== "POST") return;
    const url = new URL(req.url()).pathname;
    if (url === "/fields/revision") plans.push(req.postDataJSON().fileOnly);
    else if (
      url === "/apply" ||
      url.startsWith("/fields/") ||
      (url === "/database" && req.postDataJSON()?.action !== "read")
    )
      writes.push(url);
  });
  const selected = { module: "crmSurvey", field: "rating" };
  const drawer = page.getByRole("dialog", { name: "Inspect selection", exact: true });
  const select = async () => {
    const search = page.getByLabel("Search schema", { exact: true });
    await search.fill("crmSurvey.rating");
    await search.press("Enter");
    await button(page, "Edit crmSurvey.rating").waitFor();
  };
  const show = async () => {
    await press("Inspect selection");
    await drawer.getByText("crmSurvey.rating", { exact: true }).waitFor();
  };
  const check = async () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    assert.equal((await app.request("/project")).revision, before.revision);
  };
  await open("schema&module=crmSurvey").catch(() => {
    throw Error("Could not open generated project schema");
  });
  await select();
  return { ...ctx, before, plans, selected, drawer, show, select, check };
}

for (const runtime of ["go", "node"]) {
  const options = { timeout: 160000, skip: runtime === "go" && !process.env.KIMEPOP_GO };
  test(
    runtime +
      " inspector retries one lost preview and copies the selected declaration before reviewing all files",
    options,
    async (t) => {
      const {
        page,
        dialog,
        press,
        before,
        app,
        root,
        selected,
        drawer,
        show,
        check,
        copied,
        shot,
        reply,
        plans,
      } = await inspect(t, runtime);
      await button(page, "Edit crmSurvey.rating").click();
      await press("Advanced settings");
      await dialog.getByText("Indexed", { exact: true }).click();
      await press("Apply settings");
      await press("Done");
      await show();
      await drawer.getByText("Pending edit", { exact: true }).waitFor();
      await page.emulateMedia({ colorScheme: "dark" });
      await page.setViewportSize({ width: 320, height: 700 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      const menu = button(drawer, "Inspect · Definition");
      await menu.click();
      const popup = drawer.getByRole("listbox");
      await popup.waitFor();
      assert.equal(
        await popup.getByRole("option", { selected: true }).getAttribute("aria-label"),
        "Definition",
      );
      await page.keyboard.press("ArrowDown");
      assert.equal(
        await popup.getByRole("option", { selected: true }).getAttribute("aria-label"),
        "Definition",
      );
      await page.keyboard.press("Escape");
      assert.equal(await focused(menu), true);
      let lost = 0;
      const route = app.origin + "/review";
      const interrupt = async (route) => {
        const data = route.request().postDataJSON();
        if (!data.inspect || lost) return route.fallback();
        lost++;
        return route.abort("failed");
      };
      await page.route(route, interrupt);
      await menu.press("Enter");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      const code = popup.getByRole("option", { name: "Generated code", exact: true });
      assert.equal(await focused(code), true);
      assert.ok(
        await popup.evaluate((list) => {
          const box = list.getBoundingClientRect();
          return (
            box.left >= 0 &&
            box.right <= innerWidth &&
            box.top >= 0 &&
            box.bottom <= innerHeight + 1 &&
            list.scrollWidth <= list.clientWidth + 1
          );
        }),
        "the list and its options fit the narrow viewport",
      );
      await shot("inspector-" + runtime + "-picker");
      await assertFieldLabel(drawer.locator(".si-identity strong"), selected.module, selected.field);
      await page.keyboard.press("Enter");
      const retry = button(drawer, "Retry preview");
      await retry.waitFor();
      assert.equal(lost, 1);
      assert.equal(await focused(button(drawer, "Inspect · Generated code")), true);
      await drawer.getByRole("alert").waitFor();
      await page.unroute(route, interrupt);
      const data = await reply(
        "/review",
        () => retry.click(),
        200,
        (req) => !!req.inspect,
      );
      assert.deepEqual(data.inspect, selected);
      assert.equal(data.scope, before.design.name);
      assert.equal(data.revision, before.revision);
      assert.equal(data.id, undefined);
      await retry.waitFor({ state: "hidden" });
      const { saved, proposed, path: source } = data.generated;
      assert.match(proposed, /rating/);
      assert.match(proposed, /index"?\s*:\s*true/);
      assert.doesNotMatch(saved, /index"?\s*:\s*true/);
      const disk = () => fs.readFileSync(path.join(root, source), "utf8");
      assert.ok(disk().includes(saved));
      const excerpt = drawer.locator("pre[aria-label='Proposed declaration']");
      assert.equal(await excerpt.textContent(), proposed);
      await page.evaluate(() => {
        const write = navigator.clipboard.writeText;
        navigator.clipboard.writeText = async (value) => {
          navigator.clipboard.writeText = write;
          throw new DOMException("Clipboard blocked", "NotAllowedError");
        };
      });
      const copy = button(drawer, "Copy proposed declaration");
      await copy.click();
      await excerpt.and(page.locator(":focus")).waitFor();
      await page.locator("#notice").filter({ hasText: "Select the text to copy it." }).waitFor();
      assert.equal(await page.evaluate(() => typeof window.__copied), "undefined");
      await copied(copy, proposed);
      await copied(button(drawer, "Copy saved declaration"), saved);
      assert.ok(
        await drawer.locator(".body").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        "drawer fits at 320 CSS px with doubled text",
      );
      await page.setViewportSize({ width: 768, height: 840 });
      await page.emulateMedia({ forcedColors: "active", colorScheme: "light" });
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      const tab = button(drawer, "Generated code");
      await tab.waitFor();
      assert.equal(await tab.getAttribute("aria-pressed"), "true");
      const peers = await drawer.locator(".si-tabs button").evaluateAll((items) =>
        items.map((el) => {
          const { left, right, width, height } = el.getBoundingClientRect();
          return { left, right, width, height };
        }),
      );
      assert.equal(peers.length, 3);
      for (const [i, box] of peers.entries()) {
        assert.equal(box.height, peers[0].height);
        assert.ok(Math.abs(box.width - peers[0].width) <= 1, "equal tab widths");
        if (i > 0) assert.ok(Math.abs(box.left - peers[i - 1].right) <= 1, "touching tab segments");
      }
      await tab.press("ArrowLeft");
      await drawer.getByText("Selection", { exact: true }).waitFor();
      assert.equal(await focused(button(drawer, "Changes")), true);
      await button(drawer, "Changes").press("ArrowRight");
      await tab.scrollIntoViewIfNeeded();
      assert.ok(
        await drawer
          .locator(".si-excerpt")
          .first()
          .evaluate((panel) => {
            const [title, text] = [...panel.children].map((el) => el.getBoundingClientRect());
            return (
              title.left === text.left &&
              title.right === text.right &&
              Math.abs(text.top - title.bottom - 1) < 1
            );
          }),
        "one full-width divider between code and its header",
      );
      await shot("inspector-" + runtime + "-code");
      await press("Migration plan", drawer);
      await press("Prepare offline revision", drawer);
      await dialog
        .getByText("Apply your project changes before reviewing the saved schema.", { exact: true })
        .waitFor();
      assert.deepEqual(plans, [], "no offline file for an unsaved edit");
      await press("Done", dialog);
      await page.emulateMedia({ forcedColors: "none" });
      await page.setViewportSize({ width: 1440, height: 920 });
      await show();
      const review = await reply(
        "/review",
        () => press("Review files and SQL", drawer),
        200,
        (req) => req.task === "generate" && !req.inspect,
      );
      assert.ok(review.files.length > 0);
      const item = review.files.find((f) => f.path === source);
      assert.ok(item?.diff);
      const reviewDialog = page.getByRole("dialog", { name: "Review changes", exact: true });
      const diff = reviewDialog.getByLabel("Diff · " + source, { exact: true });
      await reviewDialog.locator("summary").filter({ hasText: source }).click();
      await diff.waitFor();
      assert.equal(await diff.textContent(), item.diff);
      await reviewDialog.getByRole("list", { name: "Reviewed files for " + before.design.name }).waitFor();
      await press("Cancel", reviewDialog);
      await reviewDialog.waitFor({ state: "hidden" });
      assert.ok(disk().includes(saved));
      await check();
    },
  );

  test(
    runtime + " saved inspector scopes offline preparation and connection setup to the open service",
    options,
    async (t) => {
      const { page, root, press, before, drawer, show, check, reply, plans, shot, enter, dialog, seen } =
        await inspect(t, runtime);
      await show();
      await drawer.getByText("Saved source", { exact: true }).waitFor();
      await press("Migration plan", drawer);
      await drawer.getByText("Source only", { exact: true }).waitFor();
      await drawer.getByText(/No database was inspected/).waitFor();
      const plan = await reply("/fields/revision", () => press("Prepare offline revision", drawer));
      assert.equal(plan.kind, "source");
      assert.ok(plan.operations.length > 0);
      assert.deepEqual(plans, [true]);
      await dialog.getByText("Review revision file", { exact: true }).waitFor();
      await button(dialog, "Create revision file").waitFor();
      assert.equal(await button(dialog, "Apply revision").count(), 0);
      const target = path.resolve(root, plan.file);
      assert.ok(target.startsWith(root + path.sep));
      assert.equal(fs.existsSync(target), false);
      await shot("inspector-" + runtime + "-review");
      await press("Cancel", dialog);
      await dialog.waitFor({ state: "hidden" });
      assert.equal(fs.existsSync(target), false);
      assert.equal(seen.length, 0);
      await show();
      await press("Migration plan", drawer);
      await enter("Configure connection", "connections", drawer);
      await button(page, "Prepare offline revision").waitFor();
      assert.match(await page.locator("#heading").innerText(), new RegExp(before.design.name));
      assert.deepEqual(
        seen.map((item) => item.action),
        ["read"],
      );
      assert.equal(fs.existsSync(target), false);
      await check();
    },
  );
}
