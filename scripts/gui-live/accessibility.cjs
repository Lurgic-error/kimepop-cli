// Optional accessibility regression runner. Supply Playwright and axe-core
// locally. Only public selector names and rule IDs are saved in the report.
const { chromium } = require("playwright");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const setup = require("../../tests/workspace-fixture.cjs");

test(
  "console and designer pages have no automated WCAG A or AA violations",
  { timeout: 280000 },
  async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-axe-"));
    const previous = process.env;
    process.env = {
      ...previous,
      KIMEPOP_GUI_HOME: home,
      DB_DRIVER: "sqlite",
      DATABASE_URL: path.join(home, "fixture.db"),
    };
    t.after(() => {
      process.env = previous;
      fs.rmSync(home, { recursive: true, force: true });
    });
    const { origin, request, read, pick } = await setup(t);
    const { session } = await request("/service", { name: "catalog", revision: (await read()).revision });
    const group = await pick();
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.name));
    page.setDefaultTimeout(10000);
    await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
    await page.goto(origin + "/?view=console");
    await page.locator(".tool-directory").waitFor();
    const tools = await page
      .locator(".tool-directory [data-view]")
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.view));
    // Discover new destinations automatically, but never lose coverage when
    // an existing tool accidentally disappears from the directory.
    const expected = [
      "schema field-rules indexes connections migrations backups",
      "numbering workflow formulas actions endpoints permissions",
      "services roles users account-policy tenants audit",
      "records api docs reports server jobs events files",
      "environment plugins tests releases",
    ].flatMap((group) => group.split(" "));
    assert.deepEqual(
      expected.filter((view) => !tools.includes(view)),
      [],
      "Missing console destinations",
    );
    const scans = [];
    const main = page.locator("#editor");
    // Verify what Chromium actually exposes to assistive technology. A
    // secondary count or hint must be available without changing the action
    // name a voice-control user can select.
    const accessibility = await page.context().newCDPSession(page);
    await accessibility.send("Accessibility.enable");
    async function checkNames(expected) {
      const { nodes } = await accessibility.send("Accessibility.getFullAXTree");
      for (const [role, name, description] of expected) {
        const matching = nodes.filter((n) => n.role?.value === role && n.name?.value === name);
        assert.equal(matching.length, 1, "Expected one " + role + " named " + name);
        if (description) assert.match(matching[0].description?.value || "", description, name);
      }
    }
    const button = (name, scope = main) => scope.getByRole("button", { name, exact: true });
    const field = (name) => main.getByLabel(name, { exact: true });
    const visit = (view, token) => page.goto(origin + "/?view=" + view + (token ? "#project=" + token : ""));
    const dialog = page.locator("dialog[open]");
    const discard = async () => {
      await button("Cancel").click();
      await button("Discard changes", dialog).click();
      await dialog.waitFor({ state: "hidden" });
    };
    t.after(() => {
      if (process.env.KP_EVIDENCE)
        fs.writeFileSync(
          path.join(process.env.KP_EVIDENCE, "accessibility.json"),
          JSON.stringify(scans, null, 2).replaceAll(session, "session").replaceAll(group, "workspace"),
        );
    });
    async function scan(route, ready) {
      await ready.waitFor({ timeout: 30000 });
      for (const theme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
        const result = await page.evaluate(async (schema) => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const report = await window.axe.run({
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          });
          // axe defers aria-controls when aria-haspopup is present. Verify this
          // relationship in both states, without suppressing the review result.
          const trigger = document.querySelector("#project-switch");
          const target = trigger.getAttribute("aria-controls");
          const options = document.getElementById(target);
          const open = options?.matches(":popover-open");
          // The background dots sit behind opaque cards. For deferred
          // contrast checks, follow each label to the first solid surface.
          // Leave any ambiguous selector or compositing effect unresolved.
          const schemaContrast = [];
          function ratioFor(selector) {
            const matches = document.querySelectorAll(selector);
            if (matches.length !== 1) return null;
            const element = matches[0];
            const placeholder = element.matches(":placeholder-shown");
            const style = getComputedStyle(element, placeholder ? "::placeholder" : null);
            const luminance = (rgb) => {
              const channels = rgb.match(/\d+(?:\.\d+)?/g)?.map(Number);
              if (channels?.length !== 3 || !rgb.startsWith("rgb(")) return null;
              return channels.reduce((sum, value, i) => {
                const v = value / 255;
                return (
                  sum +
                  [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
                );
              }, 0);
            };
            const text = luminance(style.color);
            if (text === null || style.opacity !== "1") return null;
            let surface = null;
            for (let n = element; n; n = n.parentElement) {
              const css = getComputedStyle(n);
              if (css.opacity !== "1" || css.filter !== "none" || css.mixBlendMode !== "normal") return null;
              if (surface === null) {
                if (css.backgroundImage !== "none") return null;
                if (css.backgroundColor !== "rgba(0, 0, 0, 0)") {
                  surface = luminance(css.backgroundColor);
                  if (surface === null) return null;
                }
              }
              if (n.tagName === "DIALOG") break;
            }
            if (surface === null) return null;
            return (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
          }
          if (schema) {
            for (const issue of report.incomplete.filter((item) => item.id === "color-contrast"))
              for (const node of issue.nodes)
                schemaContrast.push({
                  target: node.target,
                  ratio: node.target.length === 1 ? ratioFor(node.target[0]) : null,
                });
          }
          return {
            ...(schema ? { schemaContrast } : {}),
            switcherLinked:
              !!target &&
              document.querySelectorAll("#" + CSS.escape(target)).length === 1 &&
              trigger.getAttribute("aria-haspopup") === "listbox" &&
              trigger.getAttribute("aria-expanded") === String(open) &&
              (!open || !!options.querySelector('[role="listbox"]')),
            violations: report.violations.map((r) => ({
              id: r.id,
              nodes: r.nodes.map((node) => ({
                target: node.target,
                ratio: node.any.find((a) => a.id === "color-contrast")?.data?.contrastRatio,
              })),
            })),
            rulesPassed: report.passes.length,
            review: report.incomplete.map((r) => r.id),
            reviewTargets: report.incomplete.flatMap((r) => r.nodes.map((n) => n.target)),
          };
        }, route.startsWith("schema-"));
        assert.ok(result.rulesPassed, "No passing rules for " + route);
        scans.push({ route, theme, ...result });
        assert.ok(result.switcherLinked, "Check the project switcher relationship on " + route);
      }
    }
    // The clean entry point is the overview. Check the example's field editor explicitly.
    await visit("fields");
    await scan("draft-fields", field("Field name 1"));
    await checkNames([
      ["button", "Switch project · inventory-api"],
      ["button", "Modules", /^3$/],
      ["button", "product", /^5 fields$/],
      ["button", "Quick search", /^(?:⌘|Ctrl) K$/],
      ["button", "Identity & access (IAM)", /^External$/],
      ["button", "Node.js"],
      ["button", "Type 1 · string"],
    ]);
    await page.locator(".picker").first().click();
    await scan("types", page.getByRole("listbox"));
    await checkNames([
      ["option", "string", /^Short text$/],
      ["option", "country", /^ISO country code$/],
    ]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    await scan("tool-search", page.getByLabel("Search tools"));
    await page.keyboard.press("Escape");

    await visit("schema");
    await scan("schema-draft", button("Edit product.sku"));
    await checkNames([
      ["region", "Diagram viewport"],
      ["button", "Zoom in"],
      ["button", "Zoom out"],
      ["button", "Edit product.sku", /^string, required$/],
    ]);
    for (const name of ["Zoom in", "Zoom out"]) {
      const control = button(name);
      assert.ok(await control.locator("svg[aria-hidden=true]").isVisible(), name);
      await control.press("Enter");
    }
    await button("Open product fields").press("?");
    await scan("schema-shortcuts", dialog.locator(".shortcut").filter({ hasText: "Undo schema edit" }));
    await page.keyboard.press("Escape");
    await button("Connect from product").press("Enter");
    await scan("schema-connect", main.locator(".schema-linking"));
    await page.keyboard.press("Escape");
    await button("Edit product.sku").click();
    await scan("schema-edit", field("Field name"));
    await field("Field name").fill("name");
    await scan("schema-duplicate", main.locator("#schema-edit-error"));
    await field("Field name").press("Escape");
    await button("Discard changes", dialog).click();
    await button("Add field to product").click();
    await field("Field name").fill("variants");
    await button("Type for product · string").click();
    await scan("schema-type-list", page.getByRole("listbox"));
    await page.getByRole("option", { name: "object", exact: true }).click();
    await button("Add property").click();
    await field("Property name 1").fill("shade");
    await scan("schema-object", field("Property name 1"));
    await button("Cancel").click();
    await button("Add relationship").click();
    await scan("schema-relationship", button("Add relationship", dialog));
    await button("Cancel", dialog).click();

    await page.goto(origin);
    await scan("overview", button("View schema"));
    await checkNames([["button", "View module product", /^5 fields$/]]);
    const guide = button("Guide", page.locator("#rail"));
    await guide.press("Enter");
    await scan("project-guide", button("Set up IAM", dialog));
    await dialog.getByText("Keyboard shortcuts", { exact: true }).click();
    const helpOption = page.getByRole("checkbox", { name: "Use ? for help" });
    await scan("guide-keyboard", helpOption);
    await page.keyboard.press("Escape");
    assert.ok(await guide.evaluate((el) => el === document.activeElement));
    await guide.press("?");
    await scan("keyboard-shortcuts", helpOption);
    await page.keyboard.press("Escape");
    const switcher = button(/^Switch project · .+/, page);
    await switcher.press("Enter");
    await scan("project-switcher", page.getByRole("listbox", { name: "Projects" }));
    await page.keyboard.press("Escape");
    assert.equal(await switcher.getAttribute("aria-expanded"), "false");
    assert.ok(await switcher.evaluate((el) => el === document.activeElement));
    await switcher.click();
    await button("All projects", page).click();
    await scan("projects", field("Search projects"));
    for (const [view, action] of [
      ["service-list", "View service inventory-api"],
      ["service&owner=inventory-api", "View module product"],
      ["module&module=product", "Edit fields"],
      ["module-config&module=product", "Module permissions"],
      ["modules", "Add module"],
    ]) {
      await visit(view);
      await scan(view, button(action));
    }
    // Follow the same launch actions as the user. Both tasks now occupy the editor.
    for (const kind of ["module", "service"]) {
      if (kind === "service") await visit("service-list");
      const service = kind === "service";
      const start = service ? "Create service" : "Add module";
      await button(start).click();
      const name = field(service ? "First module" : "Module name");
      await scan("create-" + kind, name);
      if (service) await field("Service name").fill("billing");
      await name.fill("invoice");
      await button("Continue").click();
      await button("Add field").click();
      await field("Field name 1").fill("description");
      await scan("create-" + kind + "-fields", button("Review " + kind));
      await button("Review " + kind).click();
      await scan("create-" + kind + "-review", button(start));
      await discard();
    }
    await visit("project-settings");
    await scan("project-settings", field("Project name"));
    await visit("new-project");
    await scan("new-project", field("Project name"));
    await field("Project name").fill("dispatch-api");
    await button("Node.js").click();
    await button("Continue").click();
    await scan("new-project-identity", button("Standalone"));
    await button("Standalone").click();
    await scan("new-project-standalone", main.getByRole("button", { name: /^IAM database ·/ }));
    await button("Continue").click();
    await scan("new-project-review", button("Create project"));
    await discard();

    await visit("services");
    await page.getByRole("button", { name: "Examples", exact: true }).click();
    await scan("service-examples", button("Open copy", page));
    await page.getByRole("button", { name: /^Example · / }).click();
    await scan("service-example-choices", page.getByRole("listbox", { name: "Example" }));

    await visit("workspace", group);
    await scan("workspace", field("Find services"));
    await button("Workspace guide", page.locator("#rail")).click();
    await scan("workspace-guide", helpOption);
    await page.keyboard.press("Escape");
    await button("Set up catalog").click();
    await scan("workspace-member", button("Open module product"));
    await button("All services", page).first().click();
    await button("Create service").click();
    await scan("workspace-create-service", field("Service name"));
    await field("Service name").fill("billing");
    await field("First module").fill("invoice");
    await button("Continue").click();
    await scan("workspace-service-settings", field("Local port"));
    await button("Review service").click();
    await scan("workspace-service-review", button("Create billing"));
    await button("Back to settings").click();
    await discard();
    await button("Set up IAM", page).first().click();
    await scan("workspace-iam", button("Embedded"));
    await button("Embedded").click();
    await button("Continue").click();
    await scan("workspace-iam-embedded", button("Service · catalog"));
    await button("Back").click();
    await button("Standalone").click();
    await button("Continue").click();
    await scan("workspace-iam-settings", field("Local port"));
    await button("Review IAM").click();
    await scan("workspace-iam-review", button("Create identity"));
    await button("Back to settings").click();
    await discard();

    await visit("overview", session);
    await scan("open-overview", button("Manage project"));
    await button("Manage project").click();
    await scan("open-project-settings", button("Set up project"));
    assert.equal(new URL(page.url()).searchParams.get("view"), "project-settings");
    assert.ok(new URL(page.url()).hash === "#project=" + session, "Manage project changed the session");
    await button("Set up project").click();
    await scan("setup", main.getByRole("list", { name: "Setup checklist" }));
    assert.ok(new URL(page.url()).hash === "#project=" + session, "Setup changed the session");
    await visit("services", session);
    await button("Create service").click();
    await scan("new-sibling", field("Service name"));
    await field("Service name").fill("shipping");
    await field("First module").fill("shipment");
    await button("Continue").click();
    await scan("new-sibling-identity", button("External"));
    await button("Continue").click();
    await scan("new-sibling-review", button("Open service draft"));
    await discard();
    for (const route of new Set(["fields", "console", ...tools])) {
      await visit(route, session);
      await scan(route, page.locator("#module section").first());
    }
    const errors = scans.filter((r) => r.violations.length);
    const contrast = scans.flatMap((r) => r.schemaContrast || []);
    assert.deepEqual(
      contrast.filter((v) => v.ratio === null || v.ratio < 4.5),
      [],
    );
    console.log("A11Y", scans.length, "scans,", errors.length, "with reported violations");
    assert.deepEqual(pageErrors, []);
    assert.deepEqual([...new Set(errors.flatMap((s) => s.violations.map((e) => e.id)))], []);
  },
);
