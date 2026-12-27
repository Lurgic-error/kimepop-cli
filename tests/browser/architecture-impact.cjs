const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");

async function open(t, view = "architecture", nestedLink = false) {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const design = scenario();
  const fields = design.modules.find((m) => m.name === "entry" && m.service === "beta").fields;
  const { field } = await import("../../gui/web/design.mjs");
  fields.push({
    ...field("items", "object"),
    array: true,
    properties: [
      field("zone", "string"),
      { ...field("billing", "object"), properties: [field("zone", "string")] },
    ],
  });
  for (let i = 0; i < 44; i++)
    fields.push({ name: "extra" + i, type: "string", arg: "", array: false, required: false });
  const provider = design.modules.find((m) => m.name === "entry" && m.service === "beta");
  provider.behavior = { indexes: [{ fields: { rating: -1, label: 1 }, options: { unique: true } }] };
  provider.fields.find((f) => f.name === "label").options = { index: true };
  const a = (design.architecture = architectureFor(design));
  const [alpha, beta, charlie, delta, echo, foxtrot] = a.services;
  if (nestedLink) {
    const resource = a.resources.find((m) => m.service === "beta" && m.name === "entry");
    a.relations[0].field = resource.fields["items.billing.zone"];
  }
  foxtrot.label = "foxtrot";
  const second = {
    ...a.relations[0],
    id: randomUUID(),
    contract: "documents",
    from: delta.id,
    resource: "",
    field: "",
  };
  const pending = { ...second, id: randomUUID(), from: echo.id, contract: "statements", proposal: true };
  const upstream = { ...second, id: randomUUID(), from: foxtrot.id, to: delta.id, contract: "invoices" };
  a.relations.push(second, pending, upstream);
  const other = { ...second, id: randomUUID(), from: foxtrot.id, to: alpha.id, contract: "billing" };
  a.relations.push(other);
  const server = await host({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(6500);
  if (process.env.KP_IMPACT_AXE) await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, design);
  const root = "http://127.0.0.1:" + server.address().port + "/";
  await page.goto(root + "?view=" + view);
  const button = (name, ctx = page) =>
    ctx.getByRole("button", { name, exact: typeof name === "string" }).first();
  const side = page.getByRole("complementary", { name: "Architecture inspector" });
  const impact = side.locator(".impact-evidence");
  const capture = async (title) => {
    if (process.env.KP_IMPACT_AXE) {
      const violations = await page.evaluate(async () => {
        const root = document.querySelector("dialog[open]") || document.querySelector(".architecture-stage");
        const result = await axe.run(root, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        });
        return result.violations.map((x) => [x.id, x.nodes.length, x.nodes[0].target]);
      });
      assert.deepEqual(violations, [], title + " accessibility");
    }
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "impact-" + title + ".png") });
  };
  await button("Select beta").waitFor();
  return { page, root, side, impact, button, capture, a, beta, alpha, charlie, second, pending };
}

test("nested field links focus the named property inside its owner, and never reopen a finished editor", async (t) => {
  const { page, side, button, beta, a } = await open(t, "impact");
  await button("Select beta").press("Enter");
  await side.getByLabel("Search impact fields").fill("items.billing.zone");
  await button("Trace entry.items.billing.zone", side).press("Enter");
  await button("Open entry.items.billing.zone", side).press("Enter");
  const field = page.getByLabel("Property name 2.1", { exact: true });
  const check = async () => {
    await field.waitFor();
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("aria-label") === "Property name 2.1",
    );
    assert.equal(await field.inputValue(), "zone");
    assert.equal(await field.getAttribute("aria-description"), "beta / entry.items.billing.zone");
    assert.equal(await page.locator(".schema-property-context").innerText(), "beta / entry.items.billing");
    assert.equal(await page.getByLabel("Property name 1", { exact: true }).inputValue(), "zone");
    assert.equal(await page.locator(".diagram article").count(), 1);
    await page.waitForFunction(() => {
      const field = document.activeElement;
      const r = field.getBoundingClientRect();
      return r.width > 0 && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === field;
    });
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, "nested-" + page.viewportSize().width + ".png"),
      });
  };
  await check();
  const url = new URL(page.url());
  assert.equal(url.searchParams.get("memberId"), beta.id);
  assert.equal(
    url.searchParams.get("focusField"),
    a.resources.find((m) => m.service === "beta" && m.name === "entry").fields["items.billing.zone"],
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload();
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await check();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.reload();
  await check();
  await field.fill("region");
  assert.equal(await field.getAttribute("aria-description"), "beta / entry.items.billing.region");
  await button("Done").press("Enter");
  await page.waitForFunction(() => !document.querySelector(".schema-inline"));
  await button("Undo").press("Enter");
  await button("Edit entry.items").waitFor();
  assert.equal(await field.count(), 0);
  await button("Edit entry.items").press("Enter");
  assert.equal(await field.inputValue(), "zone");
  await page.keyboard.press("Escape");
  await page.goBack();
  await side.getByRole("heading", { name: "beta / entry.items.billing.zone", exact: true }).waitFor();
  for (const [param, value] of [
    ["focusField", url.searchParams.get("focusField")],
    ["focusName", "items.billing.zone"],
    ["memberId", beta.id],
  ]) {
    const bad = new URL(url);
    bad.searchParams.append(param, value);
    await page.goto(bad.href);
    await page.locator("#editor [role=alert]").first().waitFor();
    assert.equal(await field.count(), 0);
    assert.equal(await page.locator(".diagram article").count(), 0);
  }
  const missing = new URL(url);
  missing.searchParams.delete("module");
  await page.goto(missing.href);
  await page.locator("#editor [role=alert]").first().waitFor();
  assert.equal(await page.locator(".diagram article").count(), 0);
});

for (const mode of ["diagram", "table"])
  test(
    mode + " keeps nested contract IDs across explicit edits without silently attaching a replacement",
    async (t) => {
      const { page, button, side, a } = await open(t, "impact", true);
      const edge = a.relations[0];
      const resource = a.resources.find((m) => m.id === edge.resource);
      const read = async () => {
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
        const link = saved.architecture.relations.find((r) => r.id === edge.id);
        assert.equal(link.field, edge.field);
        return saved.architecture.resources.find((m) => m.id === edge.resource).fields;
      };
      await button("Select beta").press("Enter");
      await side.getByLabel("Search impact fields").fill("items.billing.zone");
      await button("Trace entry.items.billing.zone", side).press("Enter");
      await button("Open entry.items.billing.zone", side).press("Enter");
      await page.getByLabel("Property name 2.1", { exact: true }).waitFor();
      if (mode === "diagram") {
        const name = page.getByLabel("Property name 2.1", { exact: true });
        await name.fill("district");
        assert.equal(
          await button("Done").isEnabled(),
          true,
          "The explicit rename should retain its contract",
        );
        await page.getByLabel("Property name 2", { exact: true }).fill("postal");
        await page.getByLabel("Field name", { exact: true }).fill("parcels");
        await button("Done").press("Enter");
        const fields = await read();
        assert.equal(fields["parcels.postal.district"], edge.field);
        assert.equal(fields["parcels.postal"], resource.fields["items.billing"]);
        assert.equal(fields["parcels.zone"], resource.fields["items.zone"]);
        await button("Edit entry.parcels").press("Enter");
        await button("Remove property 2.1").click();
        await button("Remove property", page.locator("dialog[open]")).click();
        await button("Add property to 2").click();
        await name.fill("district");
        assert.equal(
          await button("Done").isDisabled(),
          true,
          "New property with same name must never inherit the old ID",
        );
        await button("Cancel", page.locator(".schema-inline")).press("Enter");
        assert.equal((await read())["parcels.postal.district"], edge.field);
      } else {
        await page.keyboard.press("Escape");
        await button("Open entry fields").click();
        await button("Properties (2)").click();
        await button("Properties (1)").click();
        const input = page.getByLabel("Field name 1", { exact: true });
        await input.fill("district");
        await input.blur();
        assert.equal((await read())["items.billing.district"], edge.field);
        await button("Remove field 1").click();
        await page.locator(".rule-conflict").waitFor();
        assert.equal(await page.locator("dialog[open]").count(), 0);
        assert.equal((await read())["items.billing.district"], edge.field);
      }
      await page.reload();
      await page.getByText("Saved locally", { exact: true }).first().waitFor();
      assert.equal(
        (await read())[mode === "diagram" ? "parcels.postal.district" : "items.billing.district"],
        edge.field,
      );
    },
  );

test("contract impact does not include unrelated consumers and stops at unverified operations", async (t) => {
  const { page, side, button, impact, capture, beta, second, pending, root, a } = await open(t);
  const q = side.getByLabel("Filter relationships");
  await q.fill("documents");
  await button(/HTTP · documents/, side).press("Enter");
  await button("Contract impact", side).press("Enter");
  await impact.waitFor();
  const text = await impact.innerText();
  assert.doesNotMatch(text, /place|reserve/);
  assert.deepEqual(await impact.locator("summary strong").allTextContents(), ["delta", "foxtrot"]);
  assert.match(text, /Unverified links · 1[\s\S]*alpha → foxtrot · RPC · review · Proposed/);
  assert.match(text, /delta/);
  assert.match(text, /foxtrot/);
  assert.match(text, /Direct · 1/);
  assert.match(text, /Transitive · 1/);
  await capture("contract");
  const viewport = page.locator(".map-viewport");
  const visible = () =>
    page
      .locator(".arch-node:not([hidden])")
      .evaluateAll((cards) => cards.map((card) => card.getAttribute("aria-label")).sort());
  assert.deepEqual(await visible(), ["beta", "delta"]);
  assert.match(await side.innerText(), /1 of 2 impact links hidden by filters/);
  await button("Impact only", side).press("Enter");
  assert.deepEqual(await visible(), ["beta", "delta", "foxtrot"]);
  assert.equal(await button("Impact only", side).getAttribute("aria-pressed"), "true");
  await page.waitForFunction(() => document.querySelectorAll(".arch-chip").length === 2);
  assert.equal(
    await viewport.evaluate((v) => {
      const frame = v.getBoundingClientRect();
      return [...v.querySelectorAll(".arch-node:not([hidden])")].every((node) => {
        const card = node.getBoundingClientRect();
        return (
          card.left >= frame.left - 1 &&
          card.top >= frame.top - 1 &&
          card.bottom <= frame.bottom + 1 &&
          card.right <= frame.right + 1
        );
      });
    }),
    true,
  );
  assert.equal(await q.isVisible(), false);
  await capture("contract-fit");
  const initialSize = page.viewportSize();
  await page.setViewportSize({ width: 480, height: 740 });
  await button("Map scope · Impact only", side).press("Enter");
  await page.getByRole("option", { name: "Map filters", exact: true }).click();
  await page.setViewportSize(initialSize);
  assert.equal(await button("Map filters", side).getAttribute("aria-pressed"), "true");
  assert.equal(await q.inputValue(), "documents");
  assert.deepEqual(await visible(), ["beta", "delta"]);
  assert.equal(new URL(page.url()).searchParams.get("edge"), second.id);
  await page.goBack();
  await button("Contract impact", side).waitFor();
  assert.equal(await q.inputValue(), "documents");
  await page.goto(
    root + "?view=impact&projectId=" + a.project.id + "&node=" + beta.id + "&edge=" + pending.id,
  );
  await impact.waitFor();
  assert.match(await impact.innerText(), /Direct · 0/);
  assert.match(await impact.innerText(), /statements/);
  assert.doesNotMatch(await impact.innerText(), /place|reserve/);
  await capture("stopped");
});

test("Impact navigation, scoped field search and alternate shortest paths retain service context", async (t) => {
  const { page, side, button, impact, capture, beta } = await open(t, "impact");
  await button("Select beta").press("Enter");
  await side.getByRole("heading", { name: "beta", exact: true }).first().waitFor();
  assert.equal(new URL(page.url()).searchParams.get("view"), "impact");
  await impact.waitFor();
  assert.match(await impact.innerText(), /Direct · 2/);
  await button("Trace module entry", side).press("Enter");
  await side.getByRole("heading", { name: "beta / entry", exact: true }).waitFor();
  assert.match(await impact.innerText(), /Direct · 1/);
  assert.match(await impact.innerText(), /place/);
  assert.match(await impact.innerText(), /reserve/);
  const query = side.getByLabel("Search impact fields");
  assert.ok((await side.getByRole("button", { name: /^Trace entry\./ }).count()) <= 20);
  await query.fill("no such field");
  await side.getByText(/No matching fields/).waitFor();
  await query.fill("extra43");
  await button("Trace entry.extra43").press("Enter");
  await side.getByRole("heading", { name: "beta / entry.extra43", exact: true }).waitFor();
  assert.match(await impact.innerText(), /No evidenced consumers/);
  assert.equal(new URL(page.url()).searchParams.get("node"), beta.id);
  await page.goBack();
  await side.getByRole("heading", { name: "beta / entry", exact: true }).waitFor();
  assert.equal(await query.inputValue(), "extra43");
  assert.ok(await button("Trace entry.extra43").evaluate((el) => el === document.activeElement));
  await query.fill("rating");
  await button("Trace entry.rating").press("Enter");
  await side.getByRole("heading", { name: "beta / entry.rating", exact: true }).waitFor();
  await side.getByText("Local indexes · 1", { exact: true }).waitFor();
  assert.match(await side.innerText(), /Unique index · rating descending → label ascending/);
  assert.match(await side.innerText(), /index alone does not change an API contract/);
  const routes = impact.locator("summary").filter({ hasText: "foxtrot" });
  await routes.press("Enter");
  await impact.getByText("Path 2", { exact: true }).waitFor();
  await capture("routes-1440");
  const step = routes.locator("..").getByRole("button", { name: /reserve/ });
  await step.press("Enter");
  await button("Contract impact", side).waitFor();
  await page.goBack();
  await impact.getByText("Path 2", { exact: true }).waitFor();
  // The body also contains "reserve" before WebKit restores focus.
  await page.waitForFunction(key => document.activeElement.dataset.returnKey === key,
    await step.getAttribute("data-return-key"));
  assert.ok(await step.evaluate((el) => el === document.activeElement));
  for (const [width, height] of [
    [1120, 780],
    [768, 900],
    [320, 740],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({
      colorScheme: width === 768 ? "light" : "dark",
      forcedColors: width === 768 && browserType.name() === "chromium" ? "active" : "none",
    });
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
    await routes.scrollIntoViewIfNeeded();
    assert.ok(
      await side.evaluate((el) =>
        [
          el,
          el.closest("main") || document.body,
          document.documentElement,
          ...el.querySelectorAll(".impact-evidence, .impact-evidence summary, .impact-evidence button"),
        ].every((n) => n.scrollWidth <= n.clientWidth + 1),
      ),
      "Impact fits at " + width,
    );
    await capture("routes-" + width);
  }
  await page.reload();
  await side.getByRole("heading", { name: "beta / entry.rating", exact: true }).waitFor();
  await button("Open entry.rating").press("Enter");
  await page.waitForURL((url) => url.searchParams.get("view") === "schema");
  assert.equal(new URL(page.url()).searchParams.get("memberId"), beta.id);
  await button("Edit entry.rating").waitFor();
  assert.equal(await page.locator(".diagram article").count(), 1);
});

test("an unresolved mapped contract never borrows another declaration's customers", async (t) => {
  const { page, side, button, impact, beta, root, a } = await open(t);
  const pending = a.relations.find((r) => !r.contract && r.to === beta.id);
  const url = new URL(root);
  url.search = new URLSearchParams({
    view: "impact",
    projectId: a.project.id,
    node: beta.id,
    edge: pending.id,
    resource: pending.resource,
    property: pending.field,
  });
  await page.goto(url.toString());
  await impact.waitFor();
  const text = await impact.innerText();
  assert.match(text, /Direct · 0/);
  assert.match(text, /Unresolved/);
  assert.doesNotMatch(text, /reserve|place/);
  await button("Trace entry.rating", side).press("Enter");
  await side.getByRole("heading", { name: "beta / entry.rating", exact: true }).waitFor();
  assert.match(await impact.innerText(), /Direct · 1/);
});

test("removing a dependency names one declaration, distinguishes parallel contracts and preserves them after undo", async (t) => {
  const { page, side, button, capture, a } = await open(t);
  const read = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).architecture.relations);
  const before = await read();
  await button(/HTTP · place/, side).press("Enter");
  const remove = button("Remove dependency", side);
  await remove.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Remove dependency" });
  await dialog.waitFor();
  const text = await dialog.innerText();
  assert.match(text, /Remove 1 declaration/);
  assert.match(text, /alpha → beta · HTTP · place/);
  assert.match(text, /Parallel links retained · 1[\s\S]*reserve/);
  assert.match(text, /Direct · 1[\s\S]*alpha/);
  assert.match(text, /Transitive · 2[\s\S]*charlie[\s\S]*foxtrot/);
  assert.match(text, /running services stay unchanged/);
  await capture("removal");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await read(), before);
  assert.ok(await remove.evaluate((el) => el === document.activeElement));
  await remove.press("Enter");
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const confirm = button("Remove from draft", dialog);
  await confirm.scrollIntoViewIfNeeded();
  assert.ok(
    await dialog.evaluate((el) =>
      [el, ...el.querySelectorAll(".body, footer, button")].every((n) => n.scrollWidth <= n.clientWidth + 1),
    ),
  );
  await capture("removal-mobile");
  await button("Cancel", dialog).click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(await read(), before);
  assert.ok(await remove.evaluate((el) => el === document.activeElement));
  await remove.press("Enter");
  await dialog.getByText(/alpha → beta · HTTP · place/).first().waitFor();
  await confirm.press("Enter");
  const remaining = before.filter((r) => r.id !== a.relations[0].id);
  assert.deepEqual(await read(), remaining);
  await button("Undo").press("Enter");
  assert.deepEqual(await read(), before);
  await page.reload();
  await button("Select beta").waitFor();
  assert.deepEqual(await read(), before);
});

test("Impact starts with service search in reach and scopes a large provider's incoming list", async (t) => {
  const { page, button, side, a } = await open(t, "impact");
  await button("Find a service", side).press("Enter");
  assert.ok(
    await page.getByLabel("Search services and modules").evaluate((el) => el === document.activeElement),
  );
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem("kimepop.design.1"));
    for (let i = 0; i < 80; i++)
      d.architecture.relations.push({
        ...d.architecture.relations[0],
        id: crypto.randomUUID(),
        contract: "reader-" + i,
      });
    localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  });
  await page.reload();
  await button("Select beta").click();
  await side.getByRole("heading", { name: "Inbound · 85", exact: true }).waitFor();
  const rows = side.locator(".arch-neighbors").first();
  assert.equal(await rows.getByRole("button").count(), 21);
  await button("Show more inbound", rows).press("Enter");
  assert.equal(await rows.getByRole("button").count(), 41);
  const item = rows.getByRole("button").nth(25);
  const text = await item.innerText();
  await item.press("Enter");
  await button("Contract impact", side).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("node"), a.services[1].id);
  await page.goBack();
  await side.getByRole("heading", { name: "Inbound · 85", exact: true }).waitFor();
  await page.waitForFunction((label) => document.activeElement.innerText === label, text);
  assert.ok(await item.evaluate((el) => el === document.activeElement));
});
