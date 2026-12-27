const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const fixture = require("./fixture-account.cjs");

function controls(page, runtime) {
  const button = (name, parent = page) => parent.getByRole("button", { name, exact: true }).last();
  const input = (name, parent = page) => parent.getByLabel(name, { exact: true }).last();
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const focus = async (field) =>
    assert.ok(await field.evaluate((el) => el === document.activeElement), "Expected keyboard focus");
  const reachable = async (field) => {
    await field.scrollIntoViewIfNeeded();
    assert.deepEqual(
      await field.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const target = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        if (
          b.width > 0 &&
          b.height > 0 &&
          b.left >= -1 &&
          b.right <= innerWidth + 1 &&
          b.top >= -1 &&
          b.bottom <= innerHeight + 1 &&
          el.contains(target)
        )
          return [];
        return [el.nodeName, b.left, b.right, b.top, b.bottom, target?.nodeName];
      }),
      [],
      "Control must be reachable without horizontal panning",
    );
  };
  const next = async (name, parent = page) => {
    const target = button(name, parent);
    await target.focus();
    await focus(target);
    await reachable(target);
    await page.keyboard.press("Enter");
  };
  async function resize(width, forced = false) {
    await page.setViewportSize({ width, height: width === 320 ? 390 : width === 768 ? 540 : 920 });
    await page.emulateMedia({
      colorScheme: width === 1440 ? "light" : "dark",
      reducedMotion: "reduce",
      forcedColors: forced ? "active" : "none",
    });
    await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
  }
  async function geometry() {
    const issues = await page.evaluate(() => {
      const errors = [];
      const roots = [
        document.documentElement,
        document.querySelector("#editor"),
        ...document.querySelectorAll("dialog[open], .adm-main, .adm-context, .adm-choices, .adm-options"),
      ];
      for (const node of roots)
        if (node.scrollWidth > node.clientWidth + 1)
          errors.push(
            node.nodeName + "." + node.className + " overflow " + (node.scrollWidth - node.clientWidth),
          );
      const ids = [...document.querySelectorAll("[id]")].map((el) => el.id).filter(Boolean);
      if (ids.length !== new Set(ids).size) errors.push("duplicate control id");
      for (const group of document.querySelectorAll(".adm footer,.adm .adm-actions,.adm .adm-context")) {
        const row = [...group.querySelectorAll(":scope>button,:scope>input")]
          .map((el) => el.getBoundingClientRect())
          .filter((b) => b.height);
        for (const a of row)
          for (const b of row) {
            if (Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) && a.height !== b.height)
              errors.push("peer heights " + a.height + " and " + b.height);
          }
      }
      return errors;
    });
    assert.deepEqual(issues, []);
  }
  async function capture(name, source = page) {
    if (!process.env.KP_EVIDENCE) return;
    await source.screenshot({
      path: path.join(process.env.KP_EVIDENCE, runtime + "-compact-" + name + ".png"),
      mask: [page.locator("input[type=password],.adm-setup-key,.adm-codes,.adm-table code")],
      maskColor: "#626886",
    });
  }
  const route = async (view) => {
    await resize(1440);
    await button("Console").click();
    await page
      .locator('[data-view="' + view + '"]')
      .first()
      .click();
  };
  const rejection = async (field, target) => {
    const message = target.locator("[role=alert]").filter({ hasText: /\S/ }).last();
    await message.waitFor();
    assert.equal(await field.getAttribute("aria-invalid"), "true");
    const id = await message.getAttribute("id");
    assert.ok(id && (await field.getAttribute("aria-describedby"))?.split(" ").includes(id));
    await focus(field);
    await reachable(field);
    await reachable(message);
    assert.ok(
      await message.evaluate((el) => {
        if (getComputedStyle(el).visibility !== "visible" || el.scrollWidth > el.clientWidth + 1)
          return false;
        const luma = (value) => {
          const [r, g, b] = value
            .match(/[\d.]+/g)
            .slice(0, 3)
            .map(Number)
            .map((v) => (v <= 10.31475 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4));
          return r * 0.2126 + g * 0.7152 + b * 0.0722;
        };
        const text = luma(getComputedStyle(el).color);
        const bg = luma(getComputedStyle(el.closest("section,dialog")).backgroundColor);
        return (Math.max(text, bg) + 0.05) / (Math.min(text, bg) + 0.05) >= 4.5;
      }),
      "Error contrast must reach 4.5:1",
    );
  };
  return { button, input, dialog, focus, reachable, next, resize, geometry, capture, route, rejection };
}

async function enrollment({ page, password, oneTimeCode, login, post, enrollment }, ui) {
  const { button, input, dialog, next, resize, geometry, capture, focus, reachable, rejection } = ui;
  await resize(320);
  await next("My account");
  await next("Set up authenticator");
  const setup = dialog("Set up authenticator"),
    passwordField = input("Current password", setup);
  await passwordField.waitFor();
  await geometry();
  await passwordField.fill("intentionally invalid");
  await passwordField.press("Enter");
  await rejection(passwordField, setup);
  await capture("setup-error");
  await passwordField.fill(password);
  const address = page.url();
  await page.goBack();
  await next("Cancel", dialog("Unsaved changes"));
  assert.ok(page.url() === address && (await passwordField.inputValue()) === password);
  await next("Get setup key", setup);
  const verify = dialog("Verify authenticator");
  const key = await input("Authenticator key", verify).innerText();
  assert.ok(/^[A-Z2-7]{32}$/.test(key));
  const code = input("Six-digit code", verify);
  await geometry();
  await code.fill("123");
  await code.press("Enter");
  assert.ok(await code.evaluate((el) => !el.validity.valid));
  await focus(code);
  const token = oneTimeCode(key);
  await code.fill(token);
  await next("Review enrollment", verify);
  const review = dialog("Enable two-step sign-in");
  await review.waitFor();
  await geometry();
  assert.ok(!(await review.innerText()).includes(key));
  await focus(button("Cancel", review));
  await page.keyboard.press("Escape");
  await review.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.querySelector("dialog[open] form button[type=submit]:enabled"));
  await focus(button("Review enrollment", verify));
  assert.ok((await code.inputValue()) === token);
  await resize(768);
  await geometry();
  await resize(320, true);
  await next("Review enrollment", verify);
  await next("Enable authenticator", review);
  const values = page.getByRole("list", { name: "Recovery codes" });
  await values.waitFor();
  const codes = await values.locator("li").allTextContents();
  assert.equal(codes.length, 10);
  await geometry();
  const done = button("Finish");
  assert.ok(await done.isDisabled());
  await page.keyboard.press("Escape");
  await next("Cancel", dialog("Leave without saving?"));
  const ack = input("I saved the recovery codes");
  await ack.focus();
  await ack.press("Space");
  await next("Finish");
  await resize(1440);
  await login(codes[0]);
  assert.equal(enrollment.length, 3);
  const states = [];
  for (const id of enrollment) states.push((await post("admin", "status", { id })).state);
  assert.deepEqual(states, ["rejected", "complete", "complete"]);
  assert.ok(
    !(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage, history.state]))).includes(key),
  );
}

async function directory({ page, post }, ui) {
  const { button, input, dialog, focus, next, resize, geometry, capture, route, reachable } = ui;
  await route("roles");
  await next("Add role");
  await resize(320);
  const editor = dialog("Add role");
  const name = input("Role name", editor),
    description = input("Description", editor);
  assert.equal(await name.inputValue(), "");
  await name.fill("reader");
  await description.fill("Read the ticket register");
  await input("Find Permissions", editor).fill("ticket:read");
  await page.keyboard.press("Tab");
  const grant = input("ticket:read", editor);
  await focus(grant);
  await page.keyboard.press("Space");
  assert.ok(await grant.isChecked());
  await geometry();
  await next("Create role", editor);
  const review = dialog("Review permission grants");
  await review.waitFor();
  assert.match(await review.innerText(), /Read the ticket register/);
  assert.match(await review.innerText(), /ticket:read/);
  await capture("role-review");
  await next("Cancel", review);
  await page.waitForFunction(() => document.querySelector("dialog[open] form button[type=submit]:enabled"));
  await focus(button("Create role", editor));
  await resize(768, true);
  assert.ok(await grant.isChecked());
  await geometry();
  await description.fill("View tickets");
  await next("Create role", editor);
  await next("Grant permissions", review);
  const role = page.getByRole("row").filter({ hasText: "View tickets" }).first();
  await role.waitFor();
  await resize(1440);
  await button("Edit role", role).click();
  const saved = dialog("Edit role");
  const desc = input("Description", saved);
  assert.equal(await desc.inputValue(), "View tickets");
  const target = await saved.locator("code").first().innerText();
  await desc.fill("Read tickets safely");
  const url = page.url();
  for (const attempt of [() => page.goBack(), () => page.keyboard.press("Escape")]) {
    await attempt();
    await next("Cancel", dialog("Unsaved changes"));
    assert.equal(await desc.inputValue(), "Read tickets safely");
    assert.ok(page.url() === url && (await saved.locator("code").first().innerText()) === target);
  }
  await next("Save role", saved);
  assert.ok((await review.innerText()).includes(target));
  await next("Update role", review);
  await page.getByText("Read tickets safely", { exact: true }).first().waitFor();
  await route("users");
  await next("Add user");
  const add = dialog("Add user");
  const password = crypto.randomBytes(18).toString("hex");
  await input("Email", add).fill("member@example.test");
  await input("Full name", add).fill("Sample Member");
  await input("Password", add).fill(password);
  await resize(320, true);
  await input("Find Roles", add).fill("reader");
  await page.keyboard.press("Tab");
  const assigned = input("reader", add);
  await focus(assigned);
  await assigned.press("Space");
  await geometry();
  await next("Create user", add);
  const grants = dialog("Review account access");
  const preview = await grants.innerText();
  assert.ok(preview.includes("reader") && preview.includes("Sample Member") && !preview.includes(password));
  await next("Cancel", grants);
  await resize(768);
  await input("Full name", add).fill("Updated Member");
  await next("Create user", add);
  let blocked = true;
  await page.route("**/admin", async (route) => {
    const data = route.request().postDataJSON();
    if (blocked && data.route === "POST /api/v1/users") {
      blocked = false;
      return route.fulfill({ status: 422, json: { error: "Review this test entry." } });
    }
    return route.continue();
  });
  await next("Create account", grants);
  const error = add.locator("[role=alert]").filter({ hasText: /\S/ });
  await error.waitFor();
  await reachable(error);
  await focus(error);
  assert.ok(await assigned.isChecked());
  assert.equal(await input("Full name", add).inputValue(), "Updated Member");
  await next("Create user", add);
  await next("Create account", grants);
  await page.getByText("Updated Member", { exact: true }).first().waitFor();
  await page.unroute("**/admin");
  const entries = await post("admin", "call", { route: "GET /api/v1/users" });
  const matched = entries.body.data.filter((row) => row.email === "member@example.test");
  assert.equal(matched.length, 1);
  assert.deepEqual(matched[0].roles, ["reader"]);
}

async function requests({ page, post }, ui) {
  const { button, input, dialog, focus, next, resize, geometry, capture, route, rejection, reachable } = ui;
  const collection = "/api/v1/tickets";
  await route("docs");
  const query = input("Search Generated routes");
  await query.fill(collection);
  const row = page
    .getByRole("row")
    .filter({ hasText: "ticket:create" })
    .filter({ has: page.getByText(collection, { exact: true }) })
    .first();
  await resize(320);
  await next("Inspect", row);
  const details = dialog("POST " + collection);
  await details.waitFor();
  await geometry();
  await capture("docs");
  assert.ok((await details.innerText()).includes("ticket:create"));
  await next("Test request", details);
  const endpoint = page.getByRole("button", { name: /^Endpoint ·/ });
  await endpoint.waitFor();
  assert.ok((await endpoint.innerText()).includes("POST " + collection));
  const body = page.getByRole("textbox", { name: "JSON body", exact: true });
  await body.fill("{oops");
  await next("Send request");
  await rejection(body, page.locator(".adm-main"));
  await capture("request-error");
  const payload = JSON.stringify({ name: "Keyboard fixture" });
  await body.fill(payload);
  const href = page.url();
  await page.goBack();
  await next("Keep editing", dialog("Unsaved changes"));
  assert.ok(href === page.url() && (await body.inputValue()) === payload);
  await endpoint.focus();
  await endpoint.press("Enter");
  await input("Search Endpoint").fill("GET " + collection);
  await page.keyboard.press("ArrowDown");
  // The two emitters legitimately order detail and collection routes differently.
  const choice = page.getByRole("option").first();
  assert.ok((await choice.innerText()).includes("GET " + collection));
  await focus(choice);
  await reachable(choice);
  await page.keyboard.press("Escape");
  await focus(endpoint);
  await endpoint.press("Enter");
  await input("Search Endpoint").fill("GET " + collection);
  await page.keyboard.press("Enter");
  await focus(endpoint);
  await geometry();
  const params = input("Query parameters");
  assert.ok(
    await params.evaluate((field) => {
      const canvas = document.createElement("canvas").getContext("2d");
      const style = getComputedStyle(field);
      canvas.font = style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
      return (
        canvas.measureText(field.placeholder).width <=
        field.clientWidth - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd)
      );
    }),
    "Query example fits at 200% text",
  );
  await params.fill("limit=1&limit=2");
  await next("Send request");
  await rejection(params, page.locator(".adm-main"));
  await params.fill("limit=2");
  await next("Send request");
  await page.getByText("HTTP 200", { exact: true }).waitFor();
  await resize(768, true);
  await endpoint.press("Enter");
  await input("Search Endpoint").fill("POST " + collection);
  await page.keyboard.press("Enter");
  assert.equal(await body.inputValue(), payload);
  await next("Send request");
  const review = dialog("Review API write");
  assert.ok((await review.innerText()).includes("POST " + collection));
  await geometry();
  await capture("request-forced");
  await next("Cancel", review);
  await page.waitForFunction(() => document.querySelector("button[aria-label='Send request']:enabled"));
  await focus(button("Send request"));
  await resize(1440);
  await next("Send request");
  await next("Send POST", review);
  await page
    .getByText(/^HTTP 20[01]$/)
    .first()
    .waitFor();
  const response = await post("admin", "call", { route: "GET " + collection });
  const rows = response.body.data.filter((row) => row.name === "Keyboard fixture");
  assert.equal(rows.length, 1);
}

async function returnToDocs({ page }, ui) {
  const { route, input, dialog, next, resize, focus, button } = ui;
  await route("docs");
  const filter = input("Search Generated routes");
  await filter.fill("ticket:read");
  const region = page.getByRole("region", { name: "Generated routes" });
  await next("Path", region);
  // Require a real scroll before leaving, so a static shell cannot pass by comparing zero to zero.
  await page.setViewportSize({ width: 1440, height: 420 });
  const inspect = button("Inspect", region);
  await inspect.focus();
  await inspect.scrollIntoViewIfNeeded();
  const main = page.locator("#editor");
  const previous = await main.evaluate((el) => el.scrollTop);
  assert.ok(previous > 0, `Expected a scrolled route, got ${previous}`);
  assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
  await ui.capture("docs-before");
  await inspect.press("Enter");
  await next("Test request");
  await page.getByRole("button", { name: /^Endpoint ·/ }).waitFor();
  await page.goBack();
  await inspect.waitFor();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await filter.inputValue(), "ticket:read");
  assert.ok(await region.locator('th[aria-sort="ascending"]').count());
  await focus(inspect);
  assert.ok(Math.abs(previous - (await main.evaluate((el) => el.scrollTop))) < 2);
  assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
  await ui.geometry();
  await ui.capture("docs-returned");
  await resize(1440);
  await ui.geometry();
  await ui.capture("docs-light");
}

async function liveResult({ page, post }, ui) {
  const { route, input, button, next, resize, geometry } = ui;
  const routeName = "GET /api/v1/tickets/{ticketId}";
  const root = "/api/v1/tickets";
  const create = async (name) =>
    (await post("admin", "call", { route: "POST " + root, body: { name } })).body.data;
  const first = await create("First request"),
    second = await create("Second request");
  await route("api");
  const endpoint = page.getByRole("button", { name: /^Endpoint ·/ });
  const select = async (id) => {
    await endpoint.press("Enter");
    await input("Search Endpoint").fill(id);
    await page.keyboard.press("Enter");
  };
  await select(routeName);
  const id = input("ticketId");
  await id.fill("../invalid");
  await next("Send request");
  await ui.rejection(id, page.locator(".adm-main"));
  await select("GET " + root);
  await select(routeName);
  assert.equal(await id.inputValue(), "../invalid");
  assert.ok(
    await id.evaluate(
      (el) =>
        !el.hasAttribute("aria-invalid") || !!document.getElementById(el.getAttribute("aria-describedby")),
    ),
  );
  await id.fill(first.ticketId);
  let release, loading;
  const resume = new Promise((done) => (release = done));
  const ready = new Promise((done) => (loading = done));
  await page.route(
    "**/admin",
    async (r) => {
      const data = r.request().postDataJSON();
      if (data.route !== routeName) return r.continue();
      const response = await r.fetch();
      loading(response.status());
      await resume;
      await r.fulfill({ response });
    },
    { times: 1 },
  );
  try {
    await next("Send request");
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(Error("Missing delayed service response")), 15000).unref(),
    );
    assert.equal(await Promise.race([ready, timeout]), 200);
    await id.fill(second.ticketId);
  } finally {
    release();
  }
  await page.waitForFunction(() => document.querySelector("button[aria-label='Send request']:enabled"));
  assert.equal(await page.getByText(/First request/).count(), 0);
  await next("Send request");
  await page.getByText(/Second request/).waitFor();
  await resize(320);
  await geometry();
}

async function staleAccess({ page, post }, ui) {
  const { route, next, dialog, input } = ui;
  await route("roles");
  await next("Add role");
  const form = dialog("Add role");
  await input("Role name", form).fill("scopecheck");
  await input("Description", form).fill("Review only");
  await next("Create role", form);
  const refresh = await post("admin", "refresh");
  assert.equal(refresh.status, 200);
  await next("Create role", dialog("Review permission grants"));
  const warning = form.locator("[role=alert]");
  await warning.waitFor();
  assert.match(await warning.innerText(), /session changed/i);
  assert.equal(await input("Description", form).inputValue(), "Review only");
  const roles = await post("admin", "call", { route: "GET /api/v1/roles" });
  assert.equal(roles.status, 200);
  assert.ok(!roles.body.data.some((row) => row.name === "scopecheck"));
}

async function invalidRoute({ page }, ui) {
  await ui.route("api");
  const endpoint = page.getByRole("button", { name: /^Endpoint ·/ });
  await endpoint.waitFor();
  await page.evaluate(() => history.replaceState({ ...history.state, endpoint: "GET /api/v1/missing" }, ""));
  await page.reload();
  await page.waitForSelector(".adm-main");
  assert.equal(await ui.button("Send request").count(), 0);
  assert.ok(await page.getByText(/endpoint is unavailable/i).count());
  for (const module of ["users", "roles"]) {
    await page.evaluate((name) => {
      const url = new URL(location.href);
      url.searchParams.set("module", name);
      const next = { ...history.state };
      delete next.endpoint;
      history.replaceState(next, "", url);
    }, module);
    await page.reload();
    await page.waitForSelector(".adm-main");
    assert.equal(await endpoint.count(), 1);
    assert.ok((await endpoint.innerText()).includes("GET /api/v1/" + module));
  }
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.append("module", "users");
    history.replaceState(history.state, "", url);
  });
  await page.reload();
  await page
    .getByText(/unavailable|ambiguous module/i)
    .first()
    .waitFor();
  assert.equal(await ui.button("Send request").count(), 0);
  await ui.route("api");
  await endpoint.waitFor();
}

async function changedOperator({ page, post, password, email }, ui) {
  const { route, input, dialog, next } = ui;
  const member = { email: "agent@example.test", password: crypto.randomBytes(20).toString("hex") };
  const created = await post("admin", "call", {
    route: "POST /api/v1/users",
    body: { ...member, fullName: "Test agent", roles: [], directPermissions: ["ticket:create"] },
  });
  assert.ok([200, 201].includes(created.status));
  await route("api");
  const endpoint = page.getByRole("button", { name: /^Endpoint ·/ });
  await endpoint.press("Enter");
  await input("Search Endpoint").fill("POST /api/v1/tickets");
  await page.keyboard.press("Enter");
  const body = page.getByRole("textbox", { name: "JSON body", exact: true });
  const payload = JSON.stringify({ name: "Wrong operator" });
  await body.fill(payload);
  await next("Send request");
  const dialogView = dialog("Review API write");
  await dialogView.waitFor();
  assert.equal((await post("admin", "login", member)).status, 200);
  try {
    assert.equal((await post("admin", "call", { route: "GET /api/v1/tickets" })).status, 403);
    await next("Send POST", dialogView);
    await page.waitForFunction(() => document.querySelector("button[aria-label='Send request']:enabled"));
    assert.ok(
      await page
        .locator(".adm-main [role=alert]")
        .filter({ hasText: /session changed/i })
        .count(),
    );
    assert.equal(await body.inputValue(), payload);
    assert.equal((await post("admin", "logout")).status, 200);
    assert.equal((await post("admin", "call", { route: "GET /api/v1/tickets" })).status, 401);
  } finally {
    assert.equal((await post("admin", "login", { email, password })).status, 200);
  }
  const records = await post("admin", "call", { route: "GET /api/v1/tickets" });
  assert.ok(!records.body.data.some((row) => row.name === "Wrong operator"));
}

async function disclosure({ page, post }, ui) {
  const { dialog, next, input, route, resize, geometry } = ui;
  const created = await post("admin", "call", {
    route: "POST /api/v1/tickets",
    body: { name: "History example" },
  });
  const ticket = created.body.data.ticketId;
  await route("audit");
  await input("Record ID").fill(ticket);
  await next("Read history");
  const record = dialog("Record history");
  const summary = record.locator("summary").first();
  await summary.waitFor();
  await resize(320, true);
  await geometry();
  assert.equal(await summary.locator("svg[aria-hidden=true]").count(), 1);
  assert.ok(
    await summary.evaluate(
      (el) =>
        getComputedStyle(el).listStyleType === "none" &&
        getComputedStyle(el.querySelector("svg")).stroke !== "none",
    ),
  );
  await summary.press("Enter");
  assert.ok(await summary.evaluate((el) => el.parentElement.open));
  await summary.press("Space");
  assert.ok(!(await summary.evaluate((el) => el.parentElement.open)));
  await ui.focus(summary);
  await ui.reachable(summary);
  await ui.capture("event-forced", summary);
  await next("Done", record);
}

for (const runtime of ["node", "go"]) {
  // The outer budget includes creating the service, nine independent
  // journeys and eight full reloads. Bound each journey separately so
  // setup time cannot cancel a passing enrollment in the last dialog.
  test(runtime + " short-screen authentication and administration", { timeout: 480000 }, async (t) => {
    process.env.KP_ACCOUNT_SQL = "sqlite";
    await fixture(
      t,
      runtime === "node",
      async (f) => {
        const ui = controls(f.page, runtime);
        for (const journey of [
          directory,
          requests,
          returnToDocs,
          liveResult,
          disclosure,
          staleAccess,
          invalidRoute,
          changedOperator,
          enrollment,
        ]) {
          await t.test(journey.name, { timeout: 90000 }, async () => {
            await journey(f, ui);
            assert.deepEqual(f.errors, []);
          });
          if (journey !== enrollment) {
            await ui.resize(1440);
            f.page.once("dialog", (d) => d.accept());
            await f.page.reload();
            f.page.removeAllListeners("dialog");
            await ui.button("My account").waitFor();
          }
        }
      },
      undefined,
      true,
    );
  });
}
