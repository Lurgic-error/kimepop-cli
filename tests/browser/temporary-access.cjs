const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomBytes, randomUUID } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
const execFile = require("node:util").promisify(require("node:child_process").execFile);
const setup = require("../workspace-fixture.cjs");
const { browserType } = require("./fixture-engine.cjs");

for (const runtime of ["node", "go"]) {
  test(
    runtime + " local IAM delegates a temporary role only after independent approval and can revoke it",
    async (t) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-temporary-access-"));
      const before = process.env;
      process.env = {
        ...require("../../gui/operation-runtime").toolEnvironment(before),
        KIMEPOP_GUI_HOME: home,
        KIMEPOP_GO: before.KIMEPOP_GO,
        GOPROXY: "off",
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(home, "iam.db"),
        AUTH_MODE: "jwt",
        JWT_SECRET: randomBytes(40).toString("hex"),
        JWT_ISSUER: "fixture",
        JWT_AUDIENCE: "catalog",
        APP_ENV: "test",
        LOG_LEVEL: "silent",
      };
      t.after(() => {
        process.env = before;
        fs.rmSync(home, { recursive: true, force: true });
      });
      const ws = await setup(t, runtime, "embedded");
      const root = path.join(ws.root, "services", "catalog");
      const cli =
        runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
      for (const args of [
        ["migrate", "create", "base"],
        ["migrate", "apply"],
      ]) {
        try {
          await execFile(cli[0], [...cli.slice(1), ...args], { cwd: root, timeout: 120000 });
        } catch {
          throw Error("Failed to migrate the synthetic " + runtime + " fixture.");
        }
      }
      const parent = await ws.pick();
      const workspace = await ws.request("/project", {}, 200, parent);
      const { session } = await ws.request(
        "/service",
        { name: "catalog", revision: workspace.revision },
        200,
        parent,
      );
      const { revision } = await ws.request("/project", {}, 200, session);
      const call = (route, action, options = {}, expected = 200) =>
        ws.request(route, { revision, action, ...options }, expected, session);
      const admin = (action, options = {}, expected = 200) => call("/admin", action, options, expected);
      const write = (action, options = {}) =>
        admin(action, { id: randomUUID(), confirmed: true, ...options });
      const server = async (action) => {
        const id = randomUUID();
        await call("/operations", action, { id, confirmed: true });
        for (let i = 0; i < 1200; i++) {
          const job = (await call("/operations", "status")).runs.find((r) => r.id === id);
          if (job?.finished) {
            assert.equal(job.status, "Passed", action);
            return;
          }
          await wait(100);
        }
        throw Error("Timed out waiting for the private service.");
      };
      // Pass only tool settings and the private browser profile, never the
      // generated service's signing key or database environment.
      const browser = await browserType.launch({
        env: {
          ...require("../../gui/operation-runtime").toolEnvironment(before),
          ...(before.CFFIXED_USER_HOME && { CFFIXED_USER_HOME: before.CFFIXED_USER_HOME }),
        },
      });
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
        reducedMotion: "reduce",
        colorScheme: runtime === "go" ? "light" : "dark",
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.setDefaultTimeout(24000);
      const open = (view) => {
        const url = ws.origin + "/?view=" + view + "#project=" + session;
        // The test changes the signed-in account through the host. Force
        // a fresh document even in engines treating the hash as navigation.
        return (page.url() === url ? page.reload() : page.goto(url)).catch(() => {
          throw Error("Could not reach the private control panel.");
        });
      };
      const b = (name, parent = page) => parent.getByRole("button", { name, exact: true });
      const dialog = page.locator("dialog[open]").last();
      const shot = async (name) => {
        if (before.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(before.KP_EVIDENCE, runtime + "-temporary-" + name + ".png"),
          });
      };
      await open("account-policy");
      await page.getByRole("checkbox", { name: "Enable account policy" }).waitFor();
      assert.equal(await b("Add temporary role").count(), 0);
      await page.getByRole("checkbox", { name: "Enable account policy" }).check();
      await b("Add temporary role").click();
      await dialog.getByLabel("Role name", { exact: true }).fill("counter");
      assert.equal(await dialog.getByRole("checkbox", { name: "user:delegate" }).count(), 0);
      await dialog.getByLabel("Find Permissions").fill("product:read");
      await dialog.getByText("product:read", { exact: true }).click();
      await b("Add role", dialog).click();
      await b("Add temporary role").click();
      await dialog.getByLabel("Role name", { exact: true }).fill("auditor");
      await dialog.getByText("counter", { exact: true }).click();
      await b("Add role", dialog).click();
      assert.equal(await b("Remove counter").isDisabled(), true);
      await b("Remove auditor").press("Enter");
      await dialog.getByText(/Remove auditor from the draft/).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await b("Remove counter").isDisabled());
      await b("Remove auditor").click();
      await b("Remove role", dialog).click();
      await b("Remove auditor").waitFor({ state: "hidden" });
      assert.ok(await b("Remove counter").isEnabled());
      await b("Add temporary role").click();
      await dialog.getByLabel("Role name", { exact: true }).fill("auditor");
      await dialog.getByText("counter", { exact: true }).click();
      await b("Add role", dialog).click();
      assert.ok(await b("Remove counter").isDisabled());
      await b("Edit counter").click();
      await dialog.getByText("auditor", { exact: true }).click();
      await b("Update role", dialog).click();
      await dialog.getByText(/circular/).waitFor();
      await shot("inheritance-error");
      await dialog.getByText("auditor", { exact: true }).click();
      await b("Update role", dialog).click();
      await page.getByLabel("Review interval (days)").fill("1");
      await b("Edit counter").scrollIntoViewIfNeeded();
      await shot("policy");
      assert.ok(
        await b("Edit counter").evaluate((control) => {
          const row = control.closest(".data-row");
          const section = row.closest("section");
          const actions = [...row.querySelectorAll("button")];
          return (
            section.clientWidth === row.offsetWidth &&
            actions.every((action) => action.offsetHeight === control.offsetHeight)
          );
        }),
        "Role rows reach both panel edges and have equal-height actions",
      );
      await b("Review settings").click();
      await dialog
        .getByText(/counter.*product:read/)
        .first()
        .waitFor();
      await b("Save settings", dialog).click();
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
      const settings = await call("/settings", "read");
      assert.deepEqual(settings.policy.temporaryRoles.counter.permissions, ["product:read"]);
      assert.deepEqual(settings.policy.temporaryRoles.auditor.inherits, ["counter"]);
      assert.deepEqual(settings.policy.temporaryRoles.counter.inherits, []);
      assert.equal(settings.policy.reviewDays, 1);
      assert.ok(!JSON.stringify(settings).includes(process.env.JWT_SECRET));
      const owner = "owner@example.test",
        reviewer = "reviewer@example.test",
        recipient = "reader@example.test";
      const password = randomBytes(25).toString("hex");
      const signIn = async (email) => {
        await admin("disconnect");
        assert.equal((await write("login", { email, password })).status, 200);
      };
      const create = async (email, fullName, directPermissions) => {
        const response = await write("call", {
          route: "POST /api/v1/users",
          body: { email, fullName, directPermissions, password },
        });
        assert.equal(response.status, 201, "create synthetic user");
        return response.body.data.userId;
      };
      assert.equal((await write("seed", { email: owner, password })).status, 201);
      await server("start");
      try {
        await signIn(owner);
        const info = await admin("describe");
        const readUser = info.routes.find((r) => r.id === "GET /api/v1/users").permission;
        const role = ["user:reviewAccess", "user:approveGrant", "user:renewGrant", "user:revokeGrant"];
        for (const grant of role) assert.ok(info.grants.includes(grant));
        const userId = await create(recipient, "Synthetic recipient", []);
        await create(reviewer, "Synthetic reviewer", [readUser, ...role]);
        const drawer = page.getByRole("dialog", { name: "Temporary access", exact: true });
        const review = async () => {
          await open("users");
          await page.getByLabel("Search Users", { exact: true }).fill("Synthetic recipient");
          await b("View user").press("Enter");
          await b("Temporary access", dialog).click();
          await drawer.getByText("Synthetic recipient", { exact: true }).waitFor();
        };
        await review();
        await b("Request access", drawer).click();
        const rolePicker = b("Temporary role · counter", dialog);
        await rolePicker.click();
        await page.getByRole("option", { name: "auditor", exact: true }).waitFor();
        await page.keyboard.press("Escape");
        assert.ok(
          await rolePicker.evaluate(
            (trigger) =>
              document.activeElement === trigger && trigger.getAttribute("aria-expanded") === "false",
          ),
        );
        await rolePicker.press("ArrowDown");
        await page.keyboard.press("End");
        await shot("role-picker");
        await page.keyboard.press("Enter");
        await b("Temporary role · auditor", dialog).waitFor();
        await dialog.getByLabel("Case reference", { exact: true }).fill("bad reference");
        await b("Review request", dialog).click();
        await dialog.getByText(/Enter a case reference/).waitFor();
        await dialog.getByLabel("Case reference", { exact: true }).fill("CASE-581");
        await dialog.getByLabel("Duration (hours)").fill("48");
        const offset = dialog.getByLabel("Start in (hours)");
        await offset.fill("2150");
        await b("Review request", dialog).click();
        await dialog.getByText(/within the next 90 days/).waitFor();
        await offset.fill("0");
        await page.keyboard.press("Escape");
        await dialog.getByText("Unsaved changes", { exact: true }).waitFor();
        await b("Cancel", dialog).click();
        assert.equal(await dialog.getByLabel("Case reference").inputValue(), "CASE-581");
        assert.equal(await dialog.getByLabel("Duration (hours)").inputValue(), "48");
        await b("Review request", dialog).press("Enter");
        await dialog.getByText(/product:read/).waitFor();
        await b("Submit request", dialog).click();
        const pendingBadge = drawer.getByText("Pending", { exact: true });
        const problem = page.locator('dialog[open] [role="alert"]:visible').filter({hasText:/\S/});
        await pendingBadge.or(problem).first().waitFor({timeout:60000});
        if (!await pendingBadge.isVisible()) {
          const details = (await problem.allTextContents()).join(" ").replace(/[a-zA-Z0-9_@.-]{18,}/g,"…");
          throw Error("Temporary request failed. " + details.slice(0,180));
        }
        assert.equal(await b("Approve access", drawer).count(), 0, "requester cannot approve");
        const reload = page.waitForResponse((res) =>
          res.url().endsWith("/admin") && res.request().postDataJSON().action === "review-access",
        );
        await b("Reload assignments", drawer).press("Enter");
        const checked = await reload;
        assert.equal(checked.status(), 200);
        const refreshed = await checked.json();
        assert.ok(refreshed.userId === userId && refreshed.assignments.length === 1);
        await pendingBadge.waitFor();
        assert.equal(await b("Approve access", drawer).count(), 0);
        const scoped = (authenticated) => ({
          userId,
          account: authenticated.account?.ref,
          archiveScope: authenticated.archiveScope,
        });
        const assignment = async (authenticated) =>
          (await admin("review-access", scoped(authenticated))).assignments[0];
        const first = await assignment(info);
        assert.ok(first.assignmentId === refreshed.assignments[0].assignmentId);
        assert.equal(first.role, "auditor");
        assert.equal(first.state, "pending");
        await admin("review-access", { ...scoped(info), archiveScope: randomUUID() }, 422);
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });
        await page.keyboard.press("Escape");
        await page.locator("dialog[open]").waitFor({ state: "hidden" });
        const products = async (status) => {
          assert.equal((await admin("call", { route: "GET /api/v1/products" })).status, status);
          const { archiveScope } = await admin("describe");
          const inspected = await admin("session-grants", { archiveScope, userId });
          const matches = inspected.routes.find((row) => row.id === "GET /api/v1/products")?.matches;
          assert.deepEqual(matches, [{ required: "product:read", grant: status === 200 ? "product:read" : null }]);
        };
        await signIn(recipient);
        await products(403);
        const unauthorised = await admin("describe");
        await admin("review-access", scoped(unauthorised), 422);
        await signIn(reviewer);
        await admin("review-access", scoped(info), 422);
        await review();
        await b("Approve access", drawer).waitFor();
        assert.equal(await b("Request access", drawer).count(), 0, "reviewer lacks delegation permission");
        await shot("approval");
        await b("Approve access", drawer).press("Enter");
        await b("Approve 1 grant", dialog).click();
        await drawer.getByText("Approved", { exact: true }).waitFor();
        const approved = await assignment(await admin("describe"));
        assert.equal(approved.state, "approved");
        assert.equal(approved.until, first.until);
        assert.ok(approved.approvedBy !== approved.requestedBy && approved.approvedBy !== userId);
        const stale = await admin(
          "revoke-grant",
          {
            ...scoped(await admin("describe")),
            id: randomUUID(),
            confirmed: true,
            assignmentId: first.assignmentId,
            stamp: first.stamp,
          },
          422,
        );
        assert.match(stale, /assignment changed/);
        // The service commits a review once. Drop the response and reload before
        // checking the same receipt. A second write must never be sent.
        const writes = [];
        await page.route("**/admin", async (route) => {
          const { action, id } = route.request().postDataJSON();
          if (action !== "renew-grant") return route.continue();
          writes.push(id);
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          await route.abort("failed");
        });
        await b("Review access", drawer).click();
        await dialog.getByLabel("Case reference", { exact: true }).fill("CASE-582");
        await b("Review 1 grant", dialog).click();
        await b("Check status").waitFor();
        await page.reload();
        await b("Check status").press("Enter");
        await page.getByText("Temporary access reviewed", { exact: true }).waitFor();
        assert.equal(
          await page.getByLabel("Search Users", { exact: true }).inputValue(),
          "Synthetic recipient",
        );
        assert.equal(
          await b("Refresh results").evaluate((control) => document.activeElement === control),
          true,
        );
        await shot("recovered");
        await page.unroute("**/admin");
        assert.equal(writes.length, 1);
        const renewed = await assignment(await admin("describe"));
        assert.equal(renewed.until, approved.until);
        assert.equal(renewed.reviewedBy, approved.approvedBy);
        assert.equal(renewed.reviewReason, "CASE-582");
        assert.ok(
          !(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]).includes("CASE-58"))),
        );
        await review();
        await drawer.getByText("CASE-582", { exact: true }).waitFor();
        // A new independent review has its own receipt. A normal reply keeps
        // the reviewer in the same drawer and cannot extend the grant.
        const reviews = [];
        page.on("request", r => {
          if (r.url() === ws.origin + "/admin" && r.postDataJSON().action === "renew-grant") reviews.push(r);
        });
        await b("Review access", drawer).press("Enter");
        await dialog.getByLabel("Case reference", { exact: true }).fill("CASE-583");
        const [response] = await Promise.all([
          page.waitForResponse(r => reviews.includes(r.request())),
          b("Review 1 grant", dialog).press("Enter"),
        ]);
        assert.equal(response.status(), 200);
        await drawer.getByText("Review recorded.", { exact: true }).waitFor();
        await drawer.getByText("CASE-583", { exact: true }).waitFor();
        assert.equal(reviews.length, 1);
        const next = reviews[0].postDataJSON();
        assert.ok(next.id && next.id !== writes[0]);
        const outcome = await response.json();
        assert.equal(outcome.id, next.id);
        assert.equal(outcome.state, "complete");
        assert.equal(outcome.status, 200);
        assert.equal(next.assignmentId, first.assignmentId);
        assert.equal(next.stamp, renewed.stamp);
        const reviewed = await assignment(await admin("describe"));
        assert.equal(reviewed.reviewReason, "CASE-583");
        assert.equal(reviewed.until, first.until);
        assert.equal(reviewed.reviewedBy, approved.approvedBy);
        assert.ok(!(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]).includes("CASE-583"))));
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });
        await page.keyboard.press("Escape");
        await page.locator("dialog[open]").waitFor({ state: "hidden" });
        await signIn(recipient);
        await products(200);
        // Keep a credential issued during the grant. Reopening the tester
        // must never replace that credential with the reviewer's session.
        const service = (await call("/operations", "status")).server.origin;
        assert.match(service, /^http:\/\/127\.0\.0\.1:\d+$/);
        const login = await fetch(service + "/api/v1/auth/login", {
          method: "POST",
          redirect: "error",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: recipient, password }),
        });
        assert.equal(login.status, 200);
        const credential = (await login.json()).data?.accessToken;
        assert.ok(credential);
        const tester = await browser.newPage();
        tester.setDefaultTimeout(15000);
        tester.on("pageerror", (e) => errors.push(e.name));
        const studioRead = async (status, issued = true) => {
          const query = new URLSearchParams({
            view: "api",
            module: "product",
            endpoint: "GET /api/v1/products",
          });
          await tester.goto("about:blank");
          await tester.goto(ws.origin + "/?" + query + "#project=" + session).catch(() => {
            throw Error("Could not open the private API tester.");
          });
          // Opening a new document revalidates the project on disk. Keep
          // startup separate from the controls and the actual HTTP decision.
          await tester.locator("#startup").waitFor({ state: "hidden", timeout: 30000 });
          await b("Endpoint · GET /api/v1/products", tester).waitFor();
          if (issued) {
            await b("Request options", tester).click();
            await b("Authentication · Current session", tester).press("Enter");
            await tester.getByRole("option", { name: "Temporary bearer", exact: true }).click();
            await tester
              .getByLabel("Temporary bearer", { exact: true })
              .fill(credential)
              .catch(() => {
                throw Error("Could not set the issued credential.");
              });
          }
          // Match this one Studio request before checking its rendered result.
          // A missing transport response, a wrong decision and a paint timeout
          // must be distinguishable without logging the request or its body.
          const [response] = await Promise.all([
            tester.waitForResponse((reply) => {
              if (reply.url() !== ws.origin + "/admin" || reply.request().method() !== "POST") return false;
              const request = reply.request().postDataJSON();
              if (request.route !== "GET /api/v1/products") return false;
              return issued
                ? request.action === "studio" && request.operation === "probe" && request.profile === "temporary"
                : request.action === "call";
            }),
            b("Send request", tester).click(),
          ]);
          const hostStatus = response.status();
          const decision = hostStatus === 200 ? await response.json().then((r) => r?.status, () => null) : null;
          const serviceStatus = Number.isInteger(decision) ? decision : null;
          t.diagnostic("Studio read · host " + hostStatus + " · service " + (serviceStatus ?? "unavailable"));
          assert.equal(hostStatus, 200);
          assert.equal(serviceStatus, status);
          await tester.getByRole("heading", { name: "HTTP " + status, exact: true }).waitFor();
          const result = JSON.parse(await tester.locator(".adm-code").last().innerText());
          assert.ok(status === 200 ? Array.isArray(result.data) : result.data == null && result.error?.code);
          const stored = await tester.evaluate(() =>
            JSON.stringify([location.href, history.state, sessionStorage, localStorage]),
          );
          assert.ok(!stored.includes(credential), "An issued credential was saved in the browser.");
        };
        await studioRead(200);
        await signIn(reviewer);
        await review();
        for (const [width, height, scale] of [
          [1440, 960, 1],
          [768, 900, 1],
          [320, 740, 2],
        ]) {
          await page.setViewportSize({ width, height });
          await page.evaluate((scale) => {
            document.documentElement.style.fontSize = scale * 100 + "%";
          }, scale);
          await b("Revoke access", drawer).scrollIntoViewIfNeeded();
          assert.ok(
            await drawer.evaluate((d) =>
              [d, d.querySelector(".body"), ...d.querySelectorAll("button")].every(
                (n) => n.scrollWidth <= n.clientWidth + 2,
              ),
            ),
            "drawer fits " + width,
          );
          await shot("active-" + width);
        }
        if (browserType.name() === "chromium") {
          await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
          const remove = b("Revoke access", drawer);
          await remove.focus();
          await page.keyboard.press("Tab");
          await page.keyboard.press("Shift+Tab");
          assert.ok(
            await remove.evaluate(
              (item) =>
                matchMedia("(forced-colors: active)").matches &&
                document.activeElement === item &&
                getComputedStyle(item).outlineStyle !== "none" &&
                item.scrollWidth <= item.clientWidth + 2,
            ),
            "The revocation button is reachable with visible keyboard focus in forced colors",
          );
          await shot("forced");
          await page.emulateMedia({ forcedColors: "none", reducedMotion: "reduce" });
        }
        await b("Revoke access", drawer).click();
        await dialog
          .getByText(/auditor/)
          .first()
          .waitFor();
        await b("Revoke 1 grant", dialog).click();
        await drawer.getByText("No current assignments.", { exact: true }).waitFor();
        assert.equal(await assignment(await admin("describe")), undefined);
        await studioRead(403);
        await signIn(recipient);
        await products(403);
        await studioRead(403, false);
        await signIn(owner);
        await studioRead(200, false);
        assert.deepEqual(errors, []);
      } finally {
        // Stop issuing page reads before asking the same host to stop the service.
        await page.close();
        await server("stop");
      }
    },
  );
}
