const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { generateKeyPairSync } = require("node:crypto");
const { open, project, key } = require("./fixture-admin-actions.cjs");
const tenantOperation = require("../fixtures/tenant-operation.cjs");

const task = { timeout: 240000 };
const view = (page, name) => page.waitForURL((url) => url.searchParams.get("view") === name);
const panel = (page, name) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name }) })
    .last();

test(
  "tenant connection fields reject a mismatched database type and keep private inputs out of drafts",
  task,
  async (t) => {
    const { root, run } = project(t, "go", { DB_DRIVER: "postgres", DATABASE_URL: "" });
    run("m", "product", "-f", "name:string!");
    run("migrate", "create", "base");
    const { page, route, click, button, fill, field, post, dialog } = await open(t, root);
    await route("tenants");
    await click("New tenant");
    await fill("Tenant ID", "north");
    const inputs = [
      ["Tenant signing key", key()],
      // Deliberately incompatible protocol. The host must reject it before
      // opening either connection. Neither input describes a listening host.
      ["Tenant connection", "file:///tenant-" + key()],
      ["One-time provisioning connection", "file:///owner-" + key()],
    ];
    for (const [name, value] of inputs) {
      await fill(name, value);
      assert.ok(
        await field(name).evaluate((el) => el.type === "password" && el.autocomplete === "new-password"),
      );
    }
    const response = page.waitForResponse(
      (r) => r.url().endsWith("/tenants") && r.request().postDataJSON().action === "review",
    );
    await click("Review tenant");
    assert.equal((await response).status(), 422);
    await dialog("New tenant")
      .getByText(/database type, host and database name/)
      .waitFor();
    assert.equal(await field("Tenant ID").inputValue(), "north");
    for (const [name, value] of inputs)
      assert.ok((await field(name).inputValue()) === value, "Expected unchanged private field");
    await page.keyboard.press("Escape");
    await button("Keep editing", dialog("Unsaved changes")).press("Enter");
    assert.ok(await field("Tenant ID").isVisible());
    await click("Cancel", dialog("New tenant"));
    await click("Discard changes", dialog("Unsaved changes"));
    await dialog("New tenant").waitFor({ state: "hidden" });
    const saved = await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage, history.state, document.body.innerText]),
    );
    assert.ok(
      inputs.every(([, value]) => !saved.includes(value)),
      "Private inputs must not enter persistent draft storage",
    );
    assert.equal((await post("tenants", "list")).tenants.length, 0);
  },
);

test(
  "tenant tools return to the same directory and distinguish unreceived requests from incomplete databases",
  task,
  async (t) => {
    const { root, run } = project(t, "node");
    run("m", "product", "-f", "name:string!");
    const { page, main, route, back, click, button, fill, post, shot } = await open(t, root);
    const account = panel(page, "Dedicated deployment");
    const add = button("New tenant", main);
    let failedList = false,
      failStatus = false,
      suppress = true,
      incoming = 0,
      withdrawn;
    await page.route("**/tenants", async (request) => {
      const data = request.request().postDataJSON();
      if (!failedList && data.action === "list") {
        failedList = true;
        return request.abort("failed");
      }
      if (failStatus && data.action === "status") {
        failStatus = false;
        return request.abort("failed");
      }
      if (data.action === "commit") {
        incoming++;
        if (suppress) {
          withdrawn = data;
          return request.abort("failed");
        }
      }
      return request.continue();
    });
    await route("tenants");
    await button("Reload deployments").press("Enter");
    await add.waitFor();
    assert.equal((await post("tenants", "list")).tenants.length, 0);
    for (const [name, destination] of [
      ["Environment", "environment"],
      ["Database connections", "connections"],
    ]) {
      await click(name, account);
      await view(page, destination);
      await back("tenants");
      await add.waitFor();
    }
    const create = async (name) => {
      await add.click();
      await fill("Tenant ID", name);
      await fill("Service purpose", "inventory");
      await fill("Tenant signing key", key());
      await click("Review tenant");
      await page.getByRole("dialog", { name: "Create " + name + "?" }).waitFor();
      await click("Create tenant");
    };
    await create("west");
    await main.getByText(/The response was lost/).waitFor();
    assert.ok(await add.isDisabled());
    failStatus = true;
    await click("Check status", main);
    await main.getByText(/Status unavailable/).waitFor();
    await click("Check status", main);
    await main.getByText(/No request to create west/).waitFor();
    await click("Check status", main);
    await button("Cancel request", main).waitFor();
    await shot("tenant-awaiting");
    await click("Cancel request");
    await click("Cancel setup");
    await main.getByText(/Setup for west was cancelled/).waitFor();
    assert.equal(incoming, 1);
    assert.ok(await add.isEnabled());
    suppress = false;
    assert.equal((await post("tenants", "commit", withdrawn)).error, 422);
    assert.equal((await post("tenants", "list")).tenants.length, 0);

    // An invalid migration in the disposable source causes a real host-side
    // initialization failure. No fake deployment receipt is returned.
    const revisions = path.join(root, "migrations", "kimepop");
    fs.mkdirSync(revisions, { recursive: true });
    const broken = path.join(revisions, "000001-interrupted.json");
    fs.writeFileSync(broken, "{", { flag: "wx" });
    await page.reload();
    await create("east");
    await main.getByText(/Check tenant status before continuing/).waitFor();
    const saved = async () => (await post("tenants", "list")).tenants;
    const [pending] = await saved();
    assert.ok(pending?.tenant === "east" && pending.status === "unconfirmed");
    await click("Check status", main);
    await main.getByText(/Check the database and private deployment files/).waitFor();
    await click("Check status", main);
    await main.getByText(/Check the database and private deployment files/).waitFor();
    await page.reload();
    const roster = page.getByRole("region", { name: "Tenant deployments", exact: true });
    await main.getByText(/Check the database and private deployment files/).waitFor();
    await button("Check status", roster).press("Enter");
    await main.getByText(/Check the database and private deployment files/).waitFor();
    await shot("tenant-incomplete");
    assert.equal(await button("Open east").count(), 0);
    assert.equal((await post("tenants", "open", { id: pending.id })).error, 422);
    const remaining = await saved();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, pending.id);
    assert.equal(remaining[0].status, "unconfirmed");
    assert.equal(incoming, 3, "Only the withdrawn attempt, delayed delivery and one incomplete attempt");
  },
);

test("an empty project can return from tenant tools without creating a deployment", task, async (t) => {
  const { root } = project(t, "node");
  const { page, route, button, dialog, post } = await open(t, root);
  await route("tenants");
  const tools = button("Project tools", panel(page, "Tenant deployments"));
  await tools.press("Enter");
  const actions = dialog("Project tools");
  await button("Upgrade framework", actions).waitFor();
  await page.keyboard.press("Escape");
  await actions.waitFor({ state: "hidden" });
  assert.ok(await tools.evaluate((b) => document.activeElement === b));
  assert.equal((await post("tenants", "list")).tenants.length, 0);
});

test(
  "tenant IAM refuses incomplete signing settings and a stale read leads back to the right tenant",
  task,
  async (t) => {
    const { root, run } = project(t);
    run("m", "product", "-f", "name:string!");
    run("add-iam");
    run("migrate", "create", "base");
    const { page, origin, button, post } = await open(t, root);
    const input = { tenant: "north", purpose: "inventory", secret: key() };
    const invalid = await post("tenants", "review", { ...input, secret: key().slice(0, 31) });
    assert.equal(invalid.error, 422);
    assert.equal((await post("tenants", "list")).tenants.length, 0);
    const { id } = await post("tenants", "review", input);
    assert.ok(id);
    const created = await post("tenants", "commit", { ...input, id });
    assert.equal(created.status, "complete");
    const { session } = await post("tenants", "open", { id });
    assert.ok(session);
    await page.goto(origin + "/?view=users#project=" + session).catch(() => {
      throw Error("Could not open private IAM tenant");
    });
    const account = panel(page, "Account setup");
    await button("Set up administrator", account).waitFor();
    assert.equal(await button("Tenant settings", account).count(), 0);
    const live = await post("admin", "describe");
    assert.equal(live.seedReady, true);
    assert.equal(live.tenant, "north");

    // An invalid signing key is rejected by the real host before a deployment
    // can open. Exercise only the defensive link using a stale UI response.
    // No settings, credentials, capabilities or server policies are changed.
    let stale = 0,
      seeds = 0;
    const intercept = async (route) => {
      const { action } = route.request().postDataJSON();
      if (action === "seed") seeds++;
      if (action !== "describe" || stale) return route.continue();
      const response = await route.fetch();
      const actual = await response.json();
      assert.ok(actual.seedReady && actual.iam && actual.tenant === "north");
      stale++;
      await route.fulfill({ response, json: { ...actual, seedReady: false } });
    };
    await page.route("**/admin", intercept);
    await page.reload();
    const restore = button("Tenant settings", account);
    await restore.waitFor();
    assert.equal(await button("Set up administrator", account).count(), 0);
    await restore.press("Enter");
    await view(page, "tenants");
    await panel(page, "Dedicated deployment").getByText("north", { exact: true }).first().waitFor();
    await page.unroute("**/admin", intercept);
    assert.equal(stale, 1);
    assert.equal(seeds, 0);
    const restored = await post("admin", "describe");
    assert.ok(restored.seedReady && restored.tenant === "north" && !restored.authenticated);
  },
);

test(
  "a lost tenant binding can be checked without a second send before returning to saved settings",
  task,
  async (t) => {
    const { root, run } = project(t);
    run("m", "product", "-f", "name:string!");
    run("migrate", "create", "base");
    run("migrate", "apply");
    const { page, main, route, back, button, click, fill, field, dialog, post, start, stop, shot } =
      await open(t, root);
    await route("connections");
    await click("Add connection");
    await fill("Connection name", "East storage");
    await fill("Database file", "service.db");
    await click("Test and activate");
    await page.getByText("East storage", { exact: true }).first().waitFor();
    await route("tenants");
    const account = panel(page, "Dedicated deployment");
    await click("Database connections", account);
    await view(page, "connections");
    await page.getByText("East storage", { exact: true }).first().waitFor();
    await back("tenants");
    const bind = button("Bind tenant", account);
    await bind.click();
    const values = async () =>
      Promise.all(["Tenant ID", "Token audience", "Token issuer"].map((label) => field(label).inputValue()));
    const initial = await values();
    await fill("Tenant ID", "discarded");
    await fill("Token audience", "urn:kimepop:discarded:service");
    await fill("Token issuer", "urn:kimepop:discarded:issuer");
    await fill("Private signing key", key());
    const editing = await values();
    await dialog("Bind tenant").locator("header button").click();
    await click("Cancel", dialog("Unsaved changes"));
    assert.deepEqual(await values(), editing);
    assert.ok(
      await field("Private signing key").evaluate((el) => el.type === "password" && el.value.length >= 32),
    );
    await page.keyboard.press("Escape");
    await click("Discard changes", dialog("Unsaved changes"));
    await dialog("Bind tenant").waitFor({ state: "hidden" });
    await bind.press("Enter");
    assert.deepEqual(await values(), initial, "Discard must reset all identity fields on the next binding");
    assert.ok(await field("Private signing key").evaluate((el) => !el.value));
    await fill("Tenant ID", "north");
    await fill("Token issuer", "urn:kimepop:north:local-issuer");
    const signing = field("Private signing key");
    const warning = dialog("Bind tenant").getByText("Use at least 32 bytes without spaces.", { exact: true });
    await fill("Private signing key", "short");
    await click("Review binding");
    await warning.waitFor();
    assert.equal(await signing.getAttribute("aria-invalid"), "true");
    assert.ok(await signing.evaluate((el) => document.activeElement === el));
    await fill("Token audience", "urn:kimepop:north:local-service");
    assert.ok(await warning.isVisible(), "Editing the audience must not clear a signing-key error");
    await fill("Private signing key", key());
    assert.equal(
      await warning.isVisible(),
      false,
      "Editing the signing key must clear its obsolete inline warning",
    );
    assert.equal(await signing.getAttribute("aria-invalid"), null);
    await click("Review binding");
    await page.getByText("urn:kimepop:north:local-issuer", { exact: true }).waitFor();
    await page.getByText("urn:kimepop:north:local-service", { exact: true }).waitFor();
    let submits = 0;
    await page.route("**/settings", (request) => {
      if (request.request().postDataJSON().action !== "bind-tenant") return request.continue();
      submits++;
      return request.abort("failed");
    });
    await click("Bind deployment");
    const review = button("Review saved settings", main);
    await review.waitFor();
    assert.ok(await bind.isDisabled());
    await click("Check status", main);
    await review.waitFor();
    assert.ok(await bind.isDisabled());
    await page.reload();
    await review.waitFor();
    await shot("tenant-unconfirmed-binding");
    await review.press("Enter");
    await review.waitFor({ state: "hidden" });
    await bind.waitFor();
    assert.ok(await bind.isEnabled());
    assert.equal(submits, 1);
    const saved = await post("settings", "read");
    assert.ok(
      !saved.binding && saved.profiles.some((p) => p.name === "East storage" && p.id === saved.active),
    );
    await start();
    try {
      await page.reload();
      await click("Manage server", account);
      await view(page, "server");
      await button("Stop server").waitFor();
      await back("tenants");
      await button("Manage server", account).waitFor();
    } finally {
      await stop();
    }
  },
);

test(
  "enterprise transfer recovery is read only and tenant holds require a second operator to release",
  task,
  async (t) => {
    const { root, transfers, archive, home, db } = await tenantOperation(t);
    // tenant-show validates the enterprise identity and mTLS profile even
    // for a local read. Keep the ephemeral issuer outside the application.
    const cert = path.join(home, "tls.pem");
    const privateKey = path.join(home, "private.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        privateKey,
        "-out",
        cert,
        "-days",
        "1",
        "-subj",
        "/CN=tenant-fixture",
      ],
      { stdio: "pipe" },
    );
    Object.assign(process.env, {
      TLS_CERT_FILE: cert,
      TLS_KEY_FILE: privateKey,
      TLS_CA_FILE: cert,
      JWT_PUBLIC_KEYS: JSON.stringify({
        primary: generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x,
      }),
    });
    const { page, route, button, click, main, back, shot, dialog, fill, field, post } = await open(t, root);
    await route("users");
    const provider = panel(page, "Identity provider");
    await button("Environment", provider).press("Enter");
    await view(page, "environment");
    await button("Review settings").waitFor();
    await back("users");
    assert.equal(await button("Add IAM", provider).count(), 0);
    await route("services");
    await button("Environment", main).press("Enter");
    await view(page, "environment");
    await button("Review settings").waitFor();
    let block = true,
      policies = 0,
      reads = 0,
      writes = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/admin" && request.postDataJSON()?.action === "tenantShow")
        policies++;
    });
    await page.route("**/database", (request) => {
      const data = request.request().postDataJSON();
      if (data.action === "tenant-operations") {
        if (data.operation === "commit") writes++;
        if (data.operation === "read") {
          reads++;
          if (block) {
            block = false;
            return request.abort("failed");
          }
        }
      }
      return request.continue();
    });
    await route("tenants");
    await button("Reload operation").press("Enter");
    const review = button("Review export", main);
    await review.waitFor();
    const verified = panel(page, "Verified scope");
    assert.deepEqual(await verified.locator(".adm-value strong").allTextContents(), [
      "north",
      "registry",
      "inventory",
    ]);
    assert.equal(await verified.locator("input").count(), 0);
    assert.equal(reads, 2);
    assert.equal(policies + writes, 0);
    assert.ok(await review.evaluate((item) => item === document.activeElement));
    // Wide confirmation uses a layout form with a focusable read-only body.
    // Enter on the details must not submit or approve this export implicitly.
    await review.press("Enter");
    const transfer = dialog("Export north?");
    const details = transfer.getByRole("region", { name: "Review details" });
    await details.waitFor({ timeout: 90000 });
    const layout = transfer.locator("form");
    const controls = await layout.evaluate((form) => {
      form.dataset.submitted = "0";
      form.addEventListener("submit", () => {
        form.dataset.submitted = "1";
      });
      return [...form.elements].map((el) => el.type);
    });
    assert.ok(controls.length >= 2 && controls.every((type) => type === "button"));
    await details.press("Enter");
    assert.equal(await layout.getAttribute("data-submitted"), "0");
    assert.ok(await transfer.isVisible());
    assert.equal(writes, 0);
    const cancel = page.waitForResponse(
      (r) => r.url().endsWith("/database") && r.request().postDataJSON().operation === "cancel",
    );
    await button("Cancel", transfer).press("Enter");
    assert.equal((await cancel).status(), 200);
    await transfer.waitFor({ state: "hidden" });
    assert.equal(writes + transfers(), 0);
    require("../../scripts/acceptance/control-receipt.cjs").confirm("review-enter");
    assert.equal(fs.existsSync(archive), false);
    assert.ok(await review.evaluate((item) => item === document.activeElement));
    await click("Environment", panel(page, "Verified scope"));
    await view(page, "environment");
    await back("tenants");
    await review.waitFor();
    assert.equal(policies, 0);
    const result = page.waitForResponse(
      (response) =>
        response.url().endsWith("/admin") && response.request().postDataJSON()?.action === "tenantShow",
      { timeout: 75000 },
    );
    await click("Open tenant policy", main);
    assert.equal((await result).status(), 200, "Expected a read of the generated tenant policy");
    await button("Configure tenant", main).waitFor();
    await shot("enterprise-tenant-policy");
    assert.equal(policies, 1);
    assert.equal(writes, 0);
    assert.equal(transfers(), 0);
    assert.equal(fs.existsSync(archive), false);

    const audit = () =>
      db((c) =>
        c
          .prepare("SELECT event FROM kp_audit WHERE module='_kp_tenant' AND id='profile' ORDER BY rowid")
          .all()
          .map((r) => JSON.parse(r.event)),
      );
    const choose = async (name, value) => {
      await page.getByRole("button", { name: new RegExp("^" + name + " · ") }).press("Enter");
      const option = page.getByRole("option", { name: value, exact: true });
      await option.click();
      assert.ok(await button(name + " · " + value).evaluate((el) => el === document.activeElement));
    };
    const apply = async (reviewValues) => {
      await click("Review tenant");
      const confirmation = dialog("Apply tenant policy");
      const shown = await confirmation.innerText();
      for (const value of reviewValues) assert.ok(shown.includes(value), "Review must identify " + value);
      const receipt = page.waitForResponse(
        (r) => r.url().endsWith("/admin") && r.request().postDataJSON().action === "tenantConfig",
        { timeout: 90000 },
      );
      await button("Apply tenant policy", confirmation).press("Enter");
      const response = await receipt;
      assert.equal(response.status(), 200);
      assert.equal((await response.json()).state, "complete");
      await dialog("Configure tenant").waitFor({ state: "hidden" });
      await button("Open tenant policy", main).waitFor();
      await click("Open tenant policy", main);
      await button("Configure tenant", main).waitFor({ timeout: 90000 });
      return (await post("admin", "tenantShow")).profile;
    };
    assert.equal(audit().length, 0);
    await click("Configure tenant", main);
    await fill("Display name", "North region");
    await choose("Hold module", "ticket");
    await fill("Held record ID", "t1");
    await fill("Hold reference", "CASE-18");
    await fill("Operator ID", "policy-a");
    await fill("Change reference", "SET-10");
    const expectedReview = ["ticket", "CASE-18", "t1", "north"];
    const first = await apply([...expectedReview, "policy-a", "SET-10"]);
    assert.equal(first.version, 1);
    assert.deepEqual(first.holds, [
      { module: "ticket", id: "t1", reference: "CASE-18", placedBy: "policy-a" },
    ]);
    const held = main.getByText("ticket · t1 · policy-a", { exact: true });
    await held.scrollIntoViewIfNeeded();
    await shot("tenant-held");
    await page.setViewportSize({ width: 320, height: 700 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await held.scrollIntoViewIfNeeded();
    // Check the settled review independently of the short-lived success toast.
    await page.locator("#notice").waitFor({ state: "hidden" });
    assert.ok(
      await held.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return (
          rect.left >= 0 &&
          rect.right <= innerWidth + 1 &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight + 1 &&
          el.contains(document.elementFromPoint(rect.left + 2, rect.bottom - 2)) &&
          el.scrollWidth <= el.clientWidth + 1 &&
          document.documentElement.scrollWidth <= innerWidth + 1
        );
      }),
      "The held ticket must be readable at 320 CSS px and 200% text",
    );
    await shot("tenant-held-narrow");
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    await click("Configure tenant", main);
    await choose("State", "suspended");
    await choose("Release hold", "CASE-18 · ticket · t1");
    await fill("Operator ID", "POLICY-A");
    await fill("Change reference", "SET-11");
    await click("Review tenant");
    await page.getByText("A different operator must release this hold.").waitFor();
    const operator = field("Operator ID");
    assert.equal(await operator.getAttribute("aria-invalid"), "true");
    assert.ok(await operator.evaluate((el) => document.activeElement === el));
    assert.equal(audit().length, 1);
    assert.equal(await dialog("Apply tenant policy").count(), 0);
    await fill("Operator ID", "policy-b");
    assert.equal(await operator.getAttribute("aria-invalid"), null);
    assert.equal(
      await page.getByText("A different operator must release this hold.").isVisible(),
      false,
      "Correcting the operator must clear the obsolete release warning",
    );
    const next = await apply([...expectedReview, "policy-b", "SET-11", "Suspension blocks new requests"]);
    assert.equal(next.version, 2);
    assert.equal(next.state, "suspended");
    assert.equal((next.holds || []).length, 0);
    const events = audit();
    assert.deepEqual(
      events.map((e) => [e.version, e.eventName, e.actor.operator, e.reason]),
      [
        [1, "TENANT_CONFIGURED", "policy-a", "SET-10"],
        [2, "TENANT_CONFIGURED", "policy-b", "SET-11"],
      ],
    );
    assert.deepEqual(events[0].metadata.holds, first.holds);
    assert.deepEqual(events[1].metadata.released, ["CASE-18"]);
    assert.equal(transfers(), 0);
    assert.equal(fs.existsSync(archive), false);
  },
);
