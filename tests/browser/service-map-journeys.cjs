const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { unzipSync } = require("fflate");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const { chooseLocalJSON } = require("../fixtures/local-file-picker.cjs");
const manage = require("../fixtures/managed-service.cjs");
const host = require("../../gui/server");
const template = require("../fixtures/service-links.json").integrations[0];

const button = (root, name) => root.getByRole("button", { name, exact: true });
const dialog = (page, name) => page.getByRole("dialog", { name, exact: true });
const focused = (el) => el.evaluate((node) => node === document.activeElement);
const draft = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
const params = (page) => new URL(page.url()).searchParams;

async function design(runtime = "node") {
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const field = (name, type = "string", required = false) => ({
    name,
    type,
    required,
    arg: "",
    array: false,
  });
  const project = {
    name: "orders",
    version: 1,
    runtime,
    enterprise: false,
    database: "sqlite",
    nodeDatabase: "sqlite",
    modules: [
      {
        name: "order",
        domain: "",
        statuses: ["open", "held", "released"],
        fields: [field("code", "string", true), field("count", "integer")],
      },
      {
        name: "invoice",
        domain: "",
        service: "invoicing",
        statuses: [],
        fields: [field("reference", "string", true), field("quantity", "integer")],
      },
    ],
  };
  project.architecture = architectureFor(project);
  return project;
}

async function launch(t, width, project) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    reducedMotion: "reduce",
    colorScheme: width === 320 ? "dark" : "light",
  });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  if (width === 320)
    await page.addInitScript(() =>
      document.addEventListener("DOMContentLoaded", () => (document.documentElement.style.fontSize = "200%")),
    );
  if (project) {
    const server = await host({ port: 0, chooseFolder: null });
    t.after(() => server.close());
    await page.addInitScript((d) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "yes");
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
    }, project);
    await page.goto("http://127.0.0.1:" + server.address().port + "/?view=architecture");
    await page.locator(".architecture-stage").waitFor();
  }
  return page;
}

async function choose(page, root, label, option) {
  const picker = root.getByRole("button", { name: new RegExp("^" + label + " ·") });
  await picker.press("Enter");
  await page.getByRole("option", { name: option, exact: true }).press("Enter");
  assert.ok(await focused(picker));
}

async function capture(page, root, name) {
  assert.ok(
    await root.evaluate((d) =>
      [d, d.querySelector(".body")].every((x) => x.scrollWidth <= x.clientWidth + 1),
    ),
  );
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "map-" + name + ".png") });
}

// Each shortcut must test its own link, leave the source untouched, and return
// to the same control. Test input must never reach a sender or a stored draft.
async function simulate(page, root, sample, transform) {
  const trigger = button(root, "Test mapping");
  const url = page.url();
  const sent = [];
  const observe = (r) => {
    if (r.method() !== "GET" || r.url().toLowerCase().includes(sample.toLowerCase())) sent.push(r.method());
  };
  page.on("request", observe);
  await trigger.press("Enter");
  const test = dialog(page, "Test mapping");
  const field = test.getByLabel("Source JSON");
  await field.waitFor();
  assert.ok(await focused(field));
  assert.equal(await field.inputValue(), "");
  assert.match(await test.innerText(), /orders\.order → invoicing\.invoice/);
  const run = button(test, "Run simulation");
  await field.fill('{"unmapped":1}');
  await run.click();
  assert.match(await test.getByRole("alert").innerText(), /only mapped source/);
  assert.ok(await focused(field));
  await field.fill(JSON.stringify({ code: sample, count: 0 }));
  assert.equal(await test.getByRole("alert").count(), 0);
  await run.press("Enter");
  const output = test.locator("pre");
  assert.deepEqual(JSON.parse(await output.textContent()), { reference: transform(sample), quantity: 0 });
  assert.ok(await focused(output));
  await capture(page, test, sample);
  await field.fill("{}");
  assert.equal(await output.count(), 0);
  await page.keyboard.press("Escape");
  await test.waitFor({ state: "detached" });
  page.off("request", observe);
  assert.deepEqual(sent, []);
  assert.ok(await focused(trigger));
  assert.ok(page.url() === url, "Returning from a simulation must retain the original route");
  assert.ok(
    await page.evaluate(
      (value) => !JSON.stringify([localStorage, sessionStorage]).toLowerCase().includes(value),
      sample.toLowerCase(),
    ),
  );
}

test("Manual setup reuses the OpenAPI choices, then review and filtered list test their own mapping", async (t) => {
  const project = await design("go");
  project.architecture.integrations = [template];
  const page = await launch(t, 320, project);
  const list = dialog(page, "Integrations");
  const edit = dialog(page, "New integration");
  await button(page, "Integrations").click();
  await button(list, "New integration").click();
  await choose(page, edit, "Source service", "orders");
  await choose(page, edit, "Target service", "invoicing");
  await button(edit, "Import OpenAPI").press("Enter");
  const picker = dialog(page, "Import OpenAPI");
  const schema = {
    type: "object",
    "x-version": 3,
    properties: { reference: { type: "string", example: "local-only-example" } },
    required: ["reference"],
  };
  const imported = "/incoming/v3/invoices";
  const api = {
    openapi: "3.0.3",
    info: { title: "Local", version: "3" },
    paths: {
      [imported]: {
        post: {
          requestBody: { content: { "application/json": { schema } } },
          responses: { 201: { description: "Created" } },
        },
      },
    },
  };
  const upload = () =>
    chooseLocalJSON(
      t,
      page,
      button(picker, "Choose file"),
      picker.locator('input[type="file"]'),
      "manual-order.json",
      JSON.stringify(api),
    );
  await upload();
  await picker
    .getByRole("alert")
    .filter({ hasText: /bearer authentication/ })
    .waitFor();
  assert.ok(await button(picker, "Use request").isDisabled());
  await button(picker, "Remove file").click();
  api.security = [{ bearer: [] }];
  api.components = { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } };
  await upload();
  await picker.getByText("POST " + imported, { exact: true }).waitFor();
  assert.equal(await picker.getByRole("alert").count(), 0);
  await button(picker, "Use request").press("Enter");
  await choose(page, edit, "Source for reference", "code");
  await choose(page, edit, "Transform reference", "Lowercase");
  assert.equal(await edit.getByRole("button", { name: /^Source for quantity/ }).count(), 0);
  await button(edit, "Back").click();
  await button(edit, "Edit manually").press("Enter");
  const pathInput = edit.getByLabel("Collection path");
  assert.ok(await focused(pathInput));
  assert.equal(await pathInput.inputValue(), imported);
  assert.equal(await edit.getByLabel("Contract version").inputValue(), "3");
  await capture(page, edit, "manual");
  await pathInput.fill("/local/v3/invoices");
  await button(edit, "Map fields").click();
  await button(edit, "Transform reference · Lowercase").waitFor();
  await choose(page, edit, "Source for quantity", "count");
  await button(edit, "Delivery policy").click();
  assert.equal(await edit.getByLabel("Enable delivery").isChecked(), false);
  await button(edit, "Review integration").click();
  await simulate(page, edit, "Review-Sample", (x) => x.toLowerCase());
  assert.deepEqual((await draft(page)).architecture.integrations, [template]);
  await button(edit, "Save integration").click();
  await edit.waitFor({ state: "detached" });
  await button(page, "Edit integration").waitFor();
  const { integrations } = (await draft(page)).architecture;
  assert.equal(integrations.length, 2);
  const [existing, link] = integrations;
  assert.deepEqual(existing, template);
  assert.equal(link.path, "/local/v3/invoices");
  assert.equal(link.version, 3);
  assert.equal(link.enabled, false);
  assert.deepEqual(
    link.mappings.map((m) => [m.from, m.to, m.transform]),
    [
      ["code", "reference", "lowercase"],
      ["count", "quantity", "copy"],
    ],
  );
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify(localStorage)),
    /manual-order\.json|local-only-example|Review-Sample/,
  );
  await page.reload();
  await button(page, "Integrations").press("Enter");
  const search = list.getByLabel("Search integrations");
  await search.fill(link.path);
  await list.getByText("1 of 2 integrations", { exact: true }).waitFor();
  await button(list, "Show " + link.id).waitFor();
  assert.equal(await button(list, "Show " + template.id).count(), 0);
  await simulate(page, list, "List-Sample", (x) => x.toLowerCase());
  assert.equal(await search.inputValue(), link.path);
  assert.deepEqual((await draft(page)).architecture.integrations, integrations);
});

test("Open workflow returns to the selected service and saves a first allowed transition", async (t) => {
  const page = await launch(t, 768, await design());
  const side = page.getByRole("complementary", { name: "Architecture inspector" });
  await page.getByLabel("Search services and modules", { exact: true }).fill("orders / order");
  await button(page, "orders / order").press("Enter");
  await button(side, "Transition deliveries").click();
  const deliveries = dialog(page, "Transition deliveries");
  await deliveries.getByText("orders.order", { exact: true }).waitFor();
  await capture(page, deliveries, "empty-workflow");
  await button(deliveries, "Open workflow").press("Enter");
  await deliveries.waitFor({ state: "detached" });
  const start = button(page, "Edit transitions from open");
  await start.waitFor();
  assert.equal(params(page).get("view"), "workflow");
  assert.equal(params(page).get("module"), "order");
  await start.click();
  const editor = page.locator("dialog[open]");
  await editor.getByRole("checkbox", { name: "held", exact: true }).check();
  await button(editor, "Save transitions").press("Enter");
  await editor.waitFor({ state: "detached" });
  await page.reload();
  await button(page, "Transition deliveries").press("Enter");
  await choose(page, deliveries, "Completed transition", "open → held");
  await deliveries.getByText("No deliveries for this transition yet.", { exact: true }).waitFor();
  const saved = await draft(page);
  assert.ok(saved.modules.find((m) => m.name === "order").behavior.transitions.open.includes("held"));
  assert.deepEqual(saved.architecture.integrations, []);
});

// A saved workspace supplies a real transition and its sender. There is no
// receiving process or record write. An idle sender must stay idle.
async function openSender(t, page) {
  const project = await design();
  project.modules[0].behavior = {
    initialStatus: "open",
    transitions: { open: ["held"], held: ["released"], released: [] },
  };
  const link = { ...template, trigger: "changeStatus", transition: ["open", "held"] };
  project.architecture.integrations = [link];
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-event-journey-")));
  const root = path.join(dir, project.name);
  const previous = process.env;
  let server;
  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    process.env = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env = Object.fromEntries(
    Object.entries(previous).filter(([key]) =>
      /^(HOME|PATH|USER|TMPDIR|NODE_PATH|KIMEPOP_NODE_CLI|KP_EVIDENCE)$/.test(key),
    ),
  );
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(dir, "private"),
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(dir, "sender.db"),
    AUTH_MODE: "jwt",
    JWT_SECRET: randomBytes(36).toString("hex"),
    NODE_ENV: "test",
    APP_ENV: "test",
    LOG_LEVEL: "silent",
  });
  const { plan } = await import("../../gui/web/design.mjs");
  const generate = require("../../gui/generate");
  const files = unzipSync(await generate(plan(project), AbortSignal.timeout(60000)));
  for (const [name, content] of Object.entries(files)) {
    const file = path.resolve(dir, name);
    assert.ok(file.startsWith(root + path.sep));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  for (const args of [["create", "base"], ["apply"]])
    execFileSync(process.execPath, [require.resolve("../../bin/cli.js"), "migrate", ...args], {
      cwd: path.join(root, "services", "orders"),
      stdio: "pipe",
      timeout: 20000,
    });
  server = await host({ port: 0, chooseFolder: async () => root });
  const origin = "http://127.0.0.1:" + server.address().port;
  async function post(route, session = "", data = {}) {
    const response = await fetch(origin + route, {
      method: "POST",
      body: JSON.stringify(data),
      headers: {
        origin,
        connection: "close",
        "content-type": "application/json",
        "x-kimepop-session": session,
      },
    });
    assert.equal(response.status, 200, route);
    return response.json();
  }
  const parent = (await post("/choose")).session;
  const before = await post("/project", parent);
  assert.deepEqual(before.architecture.integrations, [link]);
  await page.goto(origin + "/?view=workspace&member=orders#project=" + parent);
  await button(page, "Open orders").click();
  await button(page, "All services").waitFor();
  const hash = new URL(page.url()).hash;
  const session = hash.slice("#project=".length);
  assert.ok(session && session !== parent);
  const { revision } = await post("/project", session);
  const operate = (_, action, extra = {}) =>
    post("/operations", session, { action, revision, ...extra, ...(extra.id ? { confirmed: true } : {}) });
  await page.goto(origin + "/?view=workflow&module=order" + hash);
  await button(page, "Transition deliveries").press("Enter");
  const check = async () => {
    const after = await post("/project", parent);
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.architecture.integrations, [link]);
  };
  return { origin, link, check, operate };
}

test(
  "A saved transition simulates its mapping and reads only its managed sender's activity",
  { timeout: 120000 },
  async (t) => {
    const page = await launch(t, 1440);
    const { origin, link, check, operate } = await openSender(t, page);
    const deliveries = dialog(page, "Transition deliveries");
    const activity = button(deliveries, "Activity");
    await choose(page, deliveries, "Completed transition", "held → released");
    assert.equal(await activity.count(), 0);
    assert.equal(await button(deliveries, "Test mapping").count(), 0);
    await choose(page, deliveries, "Completed transition", "open → held");
    assert.ok((await deliveries.innerText()).includes(link.id + " · v1 · open → held"));
    await simulate(page, deliveries, "Held-Sample", (x) => x.toUpperCase());
    const reads = [];
    page.on("response", (r) => {
      if (r.url() !== origin + "/operations") return;
      const { action, linkId, version, queue } = r.request().postDataJSON();
      const scope = action === "integrationDeliveries" ? [linkId, version, queue] : [];
      reads.push([action, r.status(), ...scope]);
    });
    await page.keyboard.press(fullTab);
    assert.ok(await focused(activity));
    await page.keyboard.press("Enter");
    const detail = dialog(page, "Delivery activity");
    await detail.getByText(link.id + " · v1", { exact: true }).waitFor();
    await detail
      .getByRole("alert")
      .filter({ hasText: /source service is running/ })
      .waitFor();
    assert.deepEqual(reads, [["integrationStatus", 422]]);
    await manage(operate, "start");
    try {
      await button(detail, "Refresh activity").click();
      await detail.getByText("No attempts yet", { exact: true }).waitFor();
      // The queue is a separate scoped read after the sender summary.
      await detail.getByText("No failed deliveries to replay.", { exact: true }).waitFor();
      assert.match(await detail.innerText(), /Source · orders/);
      const checkServices = await button(detail, "Check services").boundingBox();
      const watchServices = await button(detail, "Watch services").boundingBox();
      assert.equal(checkServices.y, watchServices.y);
      assert.equal(checkServices.height, watchServices.height);
      assert.ok(Math.abs(checkServices.width - watchServices.width) <= 1);
      assert.deepEqual(reads, [
        ["integrationStatus", 422],
        ["integrationStatus", 200],
        ["integrationDeliveries", 200, link.id, link.version, "failed"],
      ]);
      await capture(page, detail, "transition-activity");
      await page.keyboard.press("Escape");
      await detail.waitFor({ state: "detached" });
      assert.ok(await focused(activity));
      assert.ok((await deliveries.innerText()).includes(link.id + " · v1 · open → held"));
      const state = await operate("operations", "integrationStatus");
      const [result] = state.integrations;
      assert.equal(result.id, link.id);
      assert.deepEqual([result.sent, result.pending, result.failed], [0, 0, 0]);
      await check();
    } finally {
      await manage(operate, "stop");
    }
  },
);
