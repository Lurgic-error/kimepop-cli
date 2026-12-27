const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const fixture = require("./fixture-account.cjs");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " IAM names and confirms a single account or role before changing its lifecycle",
    { timeout: 420000 },
    async (t) => {
      process.env.KP_ACCOUNT_SQL = "sqlite";
      await fixture(
        t,
        runtime === "node",
        async ({ page, post, config, errors }) => {
          page.setDefaultTimeout(30000);
          const call = async (route, data = {}) => {
            const result = await post("admin", "call", { route, ...data });
            assert.ok(
              [200, 201].includes(result.status),
              "Synthetic directory request failed (" + (result.status || result.error || "no status") + ")",
            );
            return result.body.data;
          };
          const open = async (view) => {
            await button("Console").click();
            await page
              .locator('[data-view="' + view + '"]')
              .first()
              .click();
          };
          const dialog = (name) => page.getByRole("dialog", { name, exact: true });
          const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).last();
          const capture = (scope, name) =>
            process.env.KP_EVIDENCE &&
            scope.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + name + ".png") });
          const row = (name) =>
            page
              .getByRole("row")
              .filter({ has: page.getByText(name, { exact: true }) })
              .filter({ has: page.getByRole("button", { name: /^View (user|role)$/ }) });
          const user = { name: "Sample reviewer", kind: "user", key: "fullName" };
          const role = { name: "trial-readers", kind: "role", key: "name" };
          await button("View user").waitFor();
          await call("POST /api/v1/roles", { body: { name: role.name, permissions: ["ticket:read"] } });
          await call("POST /api/v1/users", {
            body: {
              email: "sample-reviewer@example.test",
              password: randomBytes(22).toString("hex"),
              fullName: user.name,
              roles: [role.name],
            },
          });
          const idOf = (item) => config.modules.find((m) => m.name === item.kind + "s").idField;
          const saved = async (item) =>
            (await call("GET /api/v1/" + item.kind + "s", { query: { includeArchived: "true" } })).find(
              (r) => r[item.key] === item.name,
            );
          const review = async (item, action, previous) => {
            await button("View " + item.kind, row(item.name)).click();
            const detail = page.locator("dialog[open].adm-drawer").last();
            await detail.waitFor();
            if (!(await button(action, detail).count())) {
              // Capture only the public control labels, never the raw account data.
              await capture(detail.locator("footer"), "before-" + item.kind);
              assert.fail("The detail drawer did not identify the " + action + " action");
            }
            await button(action, detail).click();
            const sheet = dialog(action);
            await sheet.waitFor();
            for (const value of [item.name, previous[idOf(item)], String(previous.version)]) {
              assert.equal(
                await sheet.getByText(value, { exact: true }).count(),
                1,
                "Review the same name, ID and saved version",
              );
            }
            const verb = action.replace(" " + item.kind, " 1 " + item.kind);
            const yes = button(verb, sheet);
            assert.equal(await yes.count(), 1, "The action must name the single affected item");
            return { sheet, yes, detail };
          };
          const apply = async (item, action, status, { dirty = false } = {}) => {
            const prior = await saved(item);
            const { sheet, yes } = await review(item, action, prior);
            const reason = sheet.getByLabel("Reason", { exact: true });
            if (!action.startsWith("Restore")) {
              await reason.fill("Synthetic access review");
              if (dirty) {
                await page.keyboard.press("Escape");
                await button("Cancel", dialog("Unsaved changes")).click();
                assert.equal(await reason.inputValue(), "Synthetic access review");
                assert.equal((await saved(item)).version, prior.version);
              }
            }
            if (dirty || action === "Restore role") await capture(sheet, action.replaceAll(" ", "-"));
            if (action === "Restore role") {
              await page.setViewportSize({ width: 320, height: 450 });
              await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
              await page.evaluate(() => {
                document.documentElement.style.fontSize = "200%";
              });
              await yes.focus();
              await yes.scrollIntoViewIfNeeded();
              assert.ok(
                await sheet.evaluate((el) =>
                  [el, ...el.querySelectorAll(".body,footer,.adm-value")].every(
                    (node) => node.scrollWidth <= node.clientWidth + 1,
                  ),
                ),
              );
              await capture(sheet, "restore-narrow");
            }
            const changed = page.waitForResponse((res) => {
              if (!res.url().endsWith("/admin")) return false;
              const request = res.request().postDataJSON();
              return request.action === "call" && /^(PATCH|DELETE) /.test(request.route);
            });
            await yes.press("Enter");
            const response = await changed;
            const result = response.ok() ? await response.json() : {};
            // Do not attach identities, credentials or response bodies to failures.
            assert.ok(
              result.state === "complete" && result.status >= 200 && result.status < 300,
              action + " returned " + (result.status || response.status()),
            );
            await sheet.waitFor({ state: "hidden" });
            if (action === "Restore role") {
              await page.evaluate(() => {
                document.documentElement.style.fontSize = "";
              });
              await page.setViewportSize({ width: 1440, height: 920 });
            }
            if (status === "deleted") {
              // A reloading list also has no matching row. Wait for the
              // remaining system roles before checking the deleted role.
              await button("View role").waitFor();
              await row(item.name).waitFor({ state: "hidden" });
              assert.equal(await saved(item), undefined);
              return;
            }
            await row(item.name).getByText(status, { exact: true }).waitFor();
            const current = await saved(item);
            assert.equal(current.version, prior.version + 1);
            assert.equal(current[idOf(item)], prior[idOf(item)]);
            assert.equal(Boolean(current.isArchived), status === "Archived");
            if (item.kind === "user" && !current.isArchived) assert.equal(current.status, status);
          };
          // The fixture creates users through the API while the list is already open.
          await page.reload();
          await row(user.name).waitFor();
          await apply(user, "Suspend user", "suspended", { dirty: true });
          await apply(user, "Reinstate user", "active");
          await apply(user, "Archive user", "Archived");
          await apply(user, "Restore user", "active");
          await open("roles");
          await row(role.name).waitFor();
          const previous = await saved(role);
          const { sheet, yes, detail } = await review(role, "Archive role", previous);
          const reason = sheet.getByLabel("Reason", { exact: true });
          await reason.fill("Scheduled role update");
          const key = idOf(role);
          await call("PATCH /api/v1/roles/{" + key + "}", {
            body: { version: previous.version, description: "Another saved edit" },
            params: { [key]: previous[key] },
          });
          await yes.click();
          await sheet
            .getByText(/Conflict|Reload the saved version|changed since/)
            .first()
            .waitFor();
          assert.equal(await reason.inputValue(), "Scheduled role update");
          assert.equal((await saved(role)).description, "Another saved edit");
          assert.ok(!(await saved(role)).isArchived);
          await button("Cancel", sheet).click();
          await button("Discard changes", dialog("Unsaved changes")).click();
          await button("Done", detail).click();
          await apply(role, "Archive role", "Archived", { dirty: true });
          await apply(role, "Restore role", "Active");
          await apply(role, "Delete role permanently", "deleted");
          assert.deepEqual(errors, []);
        },
        undefined,
        true,
      );
    },
  );
}
