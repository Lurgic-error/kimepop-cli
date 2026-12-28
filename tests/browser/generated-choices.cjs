const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { service } = require("../fixtures/workflow-service.cjs");

async function launch(t) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  return page;
}
async function resize(page, width, scale = 1) {
  await page.setViewportSize({ width, height: 810 });
  await page.evaluate((s) => (document.documentElement.style.fontSize = s * 100 + "%"), scale);
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      ),
  );
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    "page fits at " + width,
  );
}
async function shot(page, name, control) {
  if (!process.env.KP_EVIDENCE) return;
  await control.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "generated-" + name + ".png") });
}
async function inset(group, selector = ":scope > button") {
  await group.waitFor();
  const measured = await group.evaluate((node, selector) => {
    const cells = [...node.querySelectorAll(selector)].map((b) => b.getBoundingClientRect());
    const outer = node.getBoundingClientRect();
    return {
      inset: Math.min(
        cells[0].left - outer.left,
        outer.right - cells.at(-1).right,
        cells[0].top - outer.top,
        outer.bottom - cells[0].bottom,
      ),
      joined: cells.every(
        (b, i) =>
          Math.abs(b.width - cells[0].width) <= 1 &&
          (!i || Math.abs(b.left - cells[i - 1].right) <= 1) &&
          b.height >= 32,
      ),
    };
  }, selector);
  assert.ok(measured.inset >= 3 && measured.joined, JSON.stringify(measured));
}
async function focused(control) {
  await control.waitFor();
  assert.equal(
    await control.evaluate((e) => e === document.activeElement),
    true,
    "focus transferred on switch",
  );
}
async function cancel(page, control) {
  const previous = await control.inputValue();
  await control.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Escape");
  assert.equal(await control.inputValue(), previous);
  await focused(control);
}
for (const runtime of ["go", "node"])
  test(
    runtime + " generated API explorer preserves method, search and example tabs across compact mode",
    async (t) => {
      const { server } = await service(t, runtime);
      const page = await launch(t);
      // Go's default specification omits the optional description.
      if (runtime === "go")
        await page.route(server.origin() + "/docs.json", async (route) => {
          const response = await route.fetch();
          const json = await response.json();
          json.info.description = "Claims service for the review team.";
          await route.fulfill({ response, json });
        });
      await page.goto(server.origin() + "/docs/");
      const group = page.locator("#kp-filters"),
        select = page.locator("#kp-method"),
        search = page.locator(".kp-query input");
      await group.waitFor();
      const help = page.getByRole("button", { name: "Keyboard shortcuts", exact: true });
      await help.press("Enter");
      const detail = page.locator(".kp-dialog summary");
      await detail.waitFor();
      await detail.press("Space");
      await shot(page, runtime + "-help", detail);
      assert.equal(await detail.locator("svg[aria-hidden=true]").count(), 1);
      assert.equal(await detail.evaluate((n) => getComputedStyle(n).listStyleType), "none");
      await resize(page, 320, 2);
      await shot(page, runtime + "-help-compact", detail);
      assert.ok(
        await detail.evaluate((n) => n.closest("dialog").scrollWidth <= n.closest("dialog").clientWidth + 1),
      );
      await page.keyboard.press("Escape");
      await page.locator(".kp-dialog").waitFor({ state: "detached" });
      await focused(page.locator("#kp-menu"));
      await resize(page, 1440);

      await shot(page, runtime + "-methods-wide", group);
      await inset(group);
      await search.fill("claims");
      const post = group.locator("[data-method=post]");
      await post.click();
      await page.locator(".opblock-post").first().waitFor();
      const url = page.url();
      await resize(page, 481);
      await inset(group);
      await resize(page, 480);
      await shot(page, runtime + "-methods-480", search);
      assert.equal(await group.isVisible(), false, "compact method picker");
      await focused(select);
      assert.equal(await select.inputValue(), "post");
      await cancel(page, select);
      await resize(page, 320, 2);
      assert.equal(await search.inputValue(), "claims");
      assert.equal(page.url(), url);
      await select.selectOption("get");
      await page.locator(".opblock-get").first().waitFor();
      assert.equal(await page.locator(".opblock-post").count(), 0);
      await select.selectOption("post");
      await select.focus();
      await page.locator(".opblock-post").first().waitFor();
      await resize(page, 1440);
      await focused(post);
      const operation = page.locator(".opblock-post").first();
      await operation.locator(".opblock-summary-control").click();
      const sample = operation
        .locator(".model-example")
        .filter({ has: page.locator("[role=tablist]") })
        .first();
      const tabs = sample.locator("[role=tablist]"),
        tab = sample.locator("[role=tab]").last();
      await inset(tabs, ".tablinks");
      await tab.click();
      await sample.locator("[role=tab][aria-selected=true][data-name=model]").waitFor();
      const compact = sample.locator("select.kp-example-view");
      await resize(page, 480);
      await focused(compact);
      assert.equal(await tabs.isVisible(), false);
      assert.equal(await compact.inputValue(), "model");
      await shot(page, runtime + "-example-480", compact);
      await compact.focus();
      await compact.selectOption("example");
      await sample.locator("[data-name=example][aria-selected=true]").waitFor({ state: "attached" });
      await resize(page, 1440);
      await focused(sample.locator("[data-name=example]"));
      await operation.locator(".try-out__btn").first().click();
      const body = operation.locator("textarea.body-param__text");
      const draft = '{"quantity":19}';
      await body.fill(draft);
      await resize(page, 480);
      assert.equal(await body.inputValue(), draft);
      await resize(page, 1340);
      assert.equal(await body.inputValue(), draft);
    },
  );
function configurePortal(m) {
  m.behavior = {
    initialStatus: "draft",
    transitions: m.behavior.transitions,
    customActions: {
      submit: {
        from: ["draft"],
        to: ["submitted"],
        method: "PATCH",
        path: "submit",
        event: "SUBMITTED",
        permission: "claim:submit",
      },
      approve: {
        from: ["submitted"],
        to: ["approved"],
        method: "PATCH",
        path: "approve",
        event: "APPROVED",
        permission: "claim:approve",
      },
    },
    portal: {
      version: 1,
      title: "Claims",
      columns: ["quantity"],
      commands: ["submit", "approve"],
      dashboard: true,
    },
  };
}
test("Go portal queues preserve grants and pending search through resize", async (t) => {
  const { server, env, request } = await service(t, "go", configurePortal);
  assert.equal((await request("maker", "POST", "", { quantity: 17, cost: "10.50" })).code, 201);
  const page = await launch(t);
  const token = (permissions) =>
    require("jsonwebtoken").sign({ userId: "maker", permissions }, env.JWT_SECRET, { expiresIn: "3m" });
  const signIn = async (permissions) => {
    await page.locator("#access input").fill(token(permissions));
    await page.locator("#access button").click();
    await page.locator("#rows button").first().waitFor();
  };
  await page.goto(server.origin() + "/portal");
  await signIn(["claim:*"]);
  const group = page.locator("#queues [role=group]"),
    picker = page.locator("#queues select"),
    search = page.locator("#search input");
  await shot(page, "portal-wide", group);
  await inset(group);
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/claims?")) reads++;
  });
  const draft = group.locator("button").nth(1);
  await draft.click();
  await page.locator("#summary").filter({ hasText: "draft" }).waitFor();
  await search.fill("unsubmitted");
  await draft.focus();
  await resize(page, 768);
  await page.locator("#queues").evaluate((el) => (el.style.width = "270px"));
  await focused(picker);
  await page.locator("#queues").evaluate((el) => el.style.removeProperty("width"));
  await focused(draft);
  await resize(page, 480);
  await focused(picker);
  assert.match(await picker.locator("option:checked").innerText(), /draft/);
  await cancel(page, picker);
  await picker.click();
  await shot(page, "queue-open", picker);
  await page.keyboard.press("Escape");
  await page.emulateMedia({ colorScheme: "dark" });
  await resize(page, 320, 2);
  await shot(page, "portal-narrow", picker);
  await resize(page, 1440);
  await focused(draft);
  assert.equal(await search.inputValue(), "unsubmitted");
  assert.equal(reads, 1);
  await search.fill("");
  await resize(page, 390);
  await picker.focus();
  await picker.press("Space");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.locator("#summary").filter({ hasText: "submitted" }).waitFor();
  assert.equal(await page.locator("#rows button").count(), 0);
  await picker.selectOption({ index: 0 });
  await page.locator("#rows button").first().waitFor();
  await page.locator("#leave").click();
  await signIn(["claim:read"]);
  assert.equal(await page.locator("#queues").isVisible(), false);
  assert.equal(await picker.locator("option").count(), 0);
});
test("Go SDK module picker waits for explicit choices, preserves grants and clears on sign-out", async (t) => {
  const { server, env, run, root, request } = await service(t, "go");
  assert.equal((await request("maker", "POST", "", { quantity: 47, cost: "8.10" })).code, 201);
  run("sdk");
  const page = await launch(t),
    base = "https://sdk.test";
  await page.route(base + "/api/**", async (route) =>
    route.fulfill({
      response: await route.fetch({
        url:
          server.origin() + new URL(route.request().url()).pathname + new URL(route.request().url()).search,
      }),
    }),
  );
  await page.route(base + "/sdk/**", (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({ path: path.join(root, file) });
  });
  await page.goto(base + "/sdk/admin/index.html");
  const signIn = async (permissions) =>
    page.evaluate((detail) => window.dispatchEvent(new CustomEvent("kimepop:session", { detail })), {
      token: require("jsonwebtoken").sign({ userId: "maker", permissions }, env.JWT_SECRET, {
        expiresIn: "3m",
      }),
      permissions,
    });
  await resize(page, 480);
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/claims?")) reads++;
  });
  await signIn(["claim:read"]);
  const picker = page.locator("nav select");
  await picker.waitFor();
  assert.equal(reads, 0);
  await picker.focus();
  await picker.selectOption({ index: 1 });
  await page.locator("#results table").waitFor();
  await shot(page, "sdk-480", picker);
  await resize(page, 320, 2);
  const region = page.locator("#results");
  await shot(page, "sdk-table", region);
  assert.equal(
    await region
      .locator("th")
      .first()
      .evaluate((n) => getComputedStyle(n).fontSize),
    "28px",
  );
  assert.equal(await region.getAttribute("role"), "region");
  assert.equal(await region.getAttribute("aria-labelledby"), "heading");
  await picker.press("Tab");
  await focused(region);
  await region.press("ArrowRight");
  await page.waitForFunction(() => document.querySelector("#results").scrollLeft > 0);
  await shot(page, "sdk-focused", region);
  await picker.focus();
  await resize(page, 900);
  await focused(page.locator("nav button[aria-current=true]"));
  assert.equal(reads, 1);
  await signIn([]);
  await page.locator("nav button").waitFor({ state: "detached" });
  assert.equal(await page.locator("nav option").count(), 0);
  assert.equal(await page.locator("table").count(), 0);
});

test("Go portal rejects ambiguous rows and preserves confirmed identity through a reverted edit", async (t) => {
  const { server, env, request } = await service(t, "go", (m) => {
    configurePortal(m);
    m.fields.push({ name: "district", type: "enum", arg: "north,south", array: false, required: false });
    m.behavior.portal.columns.push("district");
  });
  const saved = await request("maker", "POST", "", { quantity: 17, cost: "10.50" });
  assert.equal(saved.code, 201);
  const page = await launch(t);
  const base = server.origin();
  const writes = [];
  page.on("request", (r) => {
    if (["PATCH", "POST"].includes(r.method())) writes.push(r.method());
  });
  const path = base + "/api/v1/claims";
  let bad = "missing";
  await page.route(path + "?*", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    if (bad === "missing") delete json.data[0].claimId;
    if (bad === "duplicate") json.data.push({ ...json.data[0] });
    if (bad === "blank") json.data[0].claimId = " ";
    await route.fulfill({ response, json });
  });
  await page.goto(base + "/portal");
  await page.locator("#access input").fill(
    require("jsonwebtoken").sign({ userId: "maker", permissions: ["claim:*"] }, env.JWT_SECRET, {
      expiresIn: "2m",
    }),
  );
  await page.locator("#access button").click();
  const status = page.locator("#status");
  const row = page.locator("#rows button").first();
  await row.waitFor();
  await shot(page, "portal-identity", status);
  for (const mode of ["duplicate", "blank", "valid"]) {
    assert.match(await status.innerText(), /identify/i);
    assert.ok(await row.evaluate((n) => parseFloat(getComputedStyle(n).paddingInlineStart) > 0));
    assert.equal(await page.locator("#rows .labels").count(), 0);
    bad = mode;
    await page.getByRole("button", { name: "Retry" }).click();
    await row.waitFor();
  }
  const skip = page.getByRole("link", { name: "Skip to content" });
  await skip.press("Enter");
  await focused(page.locator("main"));
  await row.press("Enter");
  const field = page.locator("#editor input[name=quantity]");
  const cmd = page.getByRole("button", { name: "submit", exact: true });
  await field.fill("25");
  assert.ok(await cmd.isDisabled());
  await field.fill("17");
  assert.ok(await cmd.isEnabled());
  await page.keyboard.press("Escape");
  await focused(row);
  await row.press("Enter");
  const district = page.getByRole("combobox", { name: "district", exact: true });
  await field.waitFor();
  await shot(page, "portal-enum", field);
  await district.selectOption("north");
  assert.equal(
    await district.evaluate((e) => getComputedStyle(e.parentElement, "::after").pointerEvents),
    "none",
  );
  await field.fill("29");
  await resize(page, 320, 2);
  assert.equal(await field.inputValue(), "29");
  await resize(page, 768);
  await page.route(
    path + "/*",
    (route) => route.fulfill({ status: 400, json: { error: { message: "Quantity needs review." } } }),
    { times: 1 },
  );
  await page.locator("#save").click();
  await page.getByText("Quantity needs review.").waitFor();
  await field.fill("31");
  await shot(page, "portal-rejected", field);
  assert.match(await page.locator("#editor [role=alert]").innerText(), /Quantity needs review/);
  await page.locator("#save").click();
  await page.getByText("Record saved.").waitFor();
  await focused(row);
  assert.equal(await row.innerText(), "31");
  assert.equal((await request("maker", "GET", "/" + saved.data.claimId)).data.quantity, 31);
  assert.deepEqual(writes, ["PATCH", "PATCH"]);
  await row.press("Enter");
  assert.equal(await district.inputValue(), "north");
  await field.fill("35");
  await page.route(
    path + "/*",
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page.locator("#save").click();
  await page.getByRole("button", { name: "Check status" }).waitFor();
  await page.reload();
  await page.locator("#access input").fill(
    require("jsonwebtoken").sign({ userId: "maker", permissions: ["claim:*"] }, env.JWT_SECRET, {
      expiresIn: "2m",
    }),
  );
  await page.locator("#access button").click();
  await page.getByRole("button", { name: "Check status" }).press("Enter");
  await page.getByText("Write confirmed.").waitFor();
  await row.waitFor();
  assert.equal(await row.innerText(), "35");
  assert.deepEqual(writes, ["PATCH", "PATCH", "PATCH", "POST"]);
  assert.equal((await request("maker", "GET", "/" + saved.data.claimId)).data.quantity, 35);
});
