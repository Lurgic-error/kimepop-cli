const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const fixture = require("./fixture-account.cjs");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " IAM reviews removed permissions and assignments, then reconciles one saved revision",
    { timeout: 270000 },
    async (t) => {
      process.env.KP_ACCOUNT_SQL = "sqlite";
      await fixture(
        t,
        runtime === "node",
        async ({ page, post, errors }) => {
          const dialog = (name) => page.getByRole("dialog", { name, exact: true });
          const btn = (name, scope = page) => scope.getByRole("button", { name, exact: true }).last();
          const box = (name, editor) => editor.getByRole("checkbox", { name, exact: true });
          const field = (name, editor) => editor.getByLabel(name, { exact: true });
          const route = async (view) => {
            await btn("Console").click();
            await page
              .locator('[data-view="' + view + '"]')
              .first()
              .click();
          };
          const call = async (route, body) => {
            const response = await post("admin", "call", {
              route,
              ...(body ? { body } : {}),
            });
            assert.ok(
              response.status === 200 || response.status === 201,
              "Synthetic IAM fixture request was refused (" +
                (response.status || response.error || "no status") +
                ")",
            );
            return response.body?.data;
          };
          const checkLine = async (container, title, names) => {
            const label = container.getByText(title, { exact: true });
            assert.equal(await label.count(), 1, "Missing review row for " + title);
            const values = await label.locator("..").locator("strong").innerText();
            assert.equal(values, names);
          };
          const directoryRow = (label) =>
            page
              .getByRole("row")
              .filter({ has: page.getByText(label, { exact: true }) })
              .filter({ has: page.getByRole("button", { name: /^View (user|role)$/ }) });
          const edit = async (label, verb) => {
            await btn(verb, directoryRow(label)).click();
            const editor = dialog(verb);
            await editor.waitFor();
            return editor;
          };
          const layout = async (width, review, target, forced = false) => {
            await page.setViewportSize({
              width,
              height: width === 320 ? 450 : 900,
            });
            await page.emulateMedia({
              colorScheme: width === 1440 ? "light" : "dark",
              forcedColors: forced ? "active" : "none",
              reducedMotion: "reduce",
            });
            await page.evaluate(
              (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
              width,
            );
            await target.focus();
            await target.scrollIntoViewIfNeeded();
            assert.ok(
              await review.evaluate(
                (d) =>
                  d.scrollWidth <= d.clientWidth + 1 &&
                  [...d.querySelectorAll(".body,footer,.adm-value")].every(
                    (el) => el.scrollWidth <= el.clientWidth + 1,
                  ),
              ),
              "Review content must fit the dialog",
            );
            assert.ok(
              await target.evaluate((b) => {
                const rect = b.getBoundingClientRect();
                return (
                  b === document.activeElement &&
                  b.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
                );
              }),
              "The confirmation must be visible and reachable",
            );
            if (process.env.KP_EVIDENCE)
              await review.screenshot({
                path: path.join(
                  process.env.KP_EVIDENCE,
                  runtime + "-review-" + width + (forced ? "-forced" : "") + ".png",
                ),
              });
          };
          await btn("View user").waitFor();
          await call("POST /api/v1/roles", {
            name: "auditors",
            permissions: ["ticket:read"],
          });
          await call("POST /api/v1/roles", {
            name: "operators",
            permissions: ["ticket:update"],
          });
          await call("POST /api/v1/users", {
            email: "service-member@example.test",
            password: randomBytes(22).toString("hex"),
            fullName: "Service member",
            roles: ["auditors"],
            directPermissions: ["ticket:create"],
          });
          const savedRole = async () => (await call("GET /api/v1/roles")).find((r) => r.name === "auditors");
          const savedUser = async () =>
            (await call("GET /api/v1/users")).find((u) => u.fullName === "Service member");
          const initialRole = await savedRole();
          const initialUser = await savedUser();
          assert.deepEqual(initialRole.permissions, ["ticket:read"]);
          assert.deepEqual(initialUser.roles, ["auditors"]);
          const writes = [];
          let lookup;
          page.on("request", (r) => {
            if (!r.url().endsWith("/admin")) return;
            const data = r.postDataJSON();
            if (data.action === "call" && data.route?.startsWith("PATCH ")) writes.push(data.id);
            if (data.action === "status") lookup = data.id;
          });
          await route("roles");
          const role = await edit("auditors", "Edit role");
          const search = field("Find Permissions", role);
          await search.fill("ticket:read");
          await box("ticket:read", role).press("Space");
          await search.fill("ticket:create");
          await btn("Save role", role).press("Enter");
          const permissionReview = dialog("Review permission grants");
          await permissionReview.waitFor();
          const remove = btn("Remove 1 permission", permissionReview);
          if (process.env.KP_EVIDENCE && !(await remove.count()))
            await permissionReview.screenshot({
              path: path.join(process.env.KP_EVIDENCE, runtime + "-before.png"),
            });
          assert.equal(await remove.count(), 1, "Removing the last permission must name the removal");
          await checkLine(permissionReview, "Permissions to remove (1)", "ticket:read");
          await checkLine(permissionReview, "Resulting permissions", "None");
          for (const width of [1440, 768, 320]) await layout(width, permissionReview, remove);
          await layout(320, permissionReview, remove, true);
          await page.keyboard.press("Escape");
          await permissionReview.waitFor({ state: "hidden" });
          await page.waitForFunction(() => document.activeElement?.textContent === "Save role");
          assert.equal(await search.inputValue(), "ticket:create");
          assert.equal(writes.length, 0);
          assert.deepEqual((await savedRole()).permissions, ["ticket:read"]);
          await page.setViewportSize({ width: 1440, height: 930 });
          await page.emulateMedia({
            colorScheme: "light",
            forcedColors: "none",
          });
          await page.evaluate(() => (document.documentElement.style.fontSize = ""));
          await search.fill("ticket:read");
          await box("ticket:read", role).press("Space");
          assert.ok(await btn("Save role", role).isDisabled(), "Returning to the saved selection is a no-op");
          await search.fill("no match");
          await page.keyboard.press("Escape");
          await role.waitFor({ state: "hidden" });
          assert.equal(await dialog("Unsaved changes").count(), 0, "A grant search is not an account edit");
          await edit("auditors", "Edit role");
          await box("ticket:read", role).uncheck({ force: true });
          await btn("Save role", role).click();
          await remove.click();
          await role.waitFor({ state: "hidden" });
          await directoryRow("auditors").waitFor();
          const current = await savedRole();
          assert.deepEqual(current.permissions || [], []);
          assert.equal(current.version, initialRole.version + 1);
          assert.equal(writes.length, 1);
          await route("users");
          const user = await edit("Service member", "Edit user");
          await box("auditors", user).uncheck({ force: true });
          await box("operators", user).check({ force: true });
          await box("ticket:create", user).uncheck({ force: true });
          await box("ticket:read", user).check({ force: true });
          await field("Find Direct permissions", user).fill("ticket:update");
          await btn("Save user", user).click();
          const account = dialog("Review account access");
          await account.waitFor();
          await checkLine(account, "Roles to remove (1)", "auditors");
          await checkLine(account, "Roles to assign (1)", "operators");
          await checkLine(account, "Direct permissions to remove (1)", "ticket:create");
          await checkLine(account, "Direct permissions to grant (1)", "ticket:read");
          await btn("Cancel", account).press("Enter");
          assert.equal(writes.length, 1);
          assert.deepEqual((await savedUser()).roles, ["auditors"]);
          assert.ok(await box("operators", user).isChecked());
          await btn("Save user", user).click();
          await page.route("**/admin", async (route) => {
            if (route.request().postDataJSON().route?.startsWith("PATCH /api/v1/users/")) {
              await route.fetch();
              return route.abort("failed");
            }
            return route.continue();
          });
          await btn("Update access", account).click();
          await btn("Check status").waitFor();
          await page.reload();
          await btn("Check status").click();
          await btn("Refresh results").click();
          await page.unroute("**/admin");
          await directoryRow("Service member").waitFor();
          const confirmed = await savedUser();
          assert.equal(writes.length, 2);
          assert.ok(lookup === writes[1]);
          assert.equal(confirmed.version, initialUser.version + 1);
          assert.deepEqual(confirmed.roles, ["operators"]);
          assert.deepEqual(confirmed.directPermissions, ["ticket:read"]);
          await edit("Service member", "Edit user");
          assert.ok(await box("operators", user).isChecked());
          assert.ok(!(await box("auditors", user).isChecked()));
          assert.ok(await box("ticket:read", user).isChecked());
          assert.ok(await btn("Save user", user).isDisabled());
          assert.deepEqual(errors, []);
        },
        undefined,
        true,
      );
    },
  );
}
