const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
const checkIAMCard = require("./fixture-iam-card.cjs");

for (const runtime of ["go", "node"]) {
  test(runtime + " schema protects IAM definitions while saving editable relationships", async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-schema-iam-"));
    const root = path.join(tmp, "inventory");
    const before = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = path.join(tmp, "state");
    t.after(() => {
      if (before === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = before;
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const cli =
      runtime === "go"
        ? [process.env.KIMEPOP_GO || "kimepop-go"]
        : [process.execPath, require.resolve("../../bin/cli")];
    const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
    run(tmp, "new", "inventory", "--db", "sqlite");
    run(root, "m", "ticket", "-f", "title:string!");
    run(root, "m", "category", "-f", "name:string!");
    run(root, "add-iam");
    const managed = ["users", "roles", "sessions"];
    const sources = () =>
      managed.map((name) => {
        const folder = path.join(root, runtime === "go" ? "internal" : "src", "modules", name);
        const spec = fs.readdirSync(folder).find((file) => file.includes(".spec."));
        return fs.readFileSync(path.join(folder, spec), "utf8");
      });
    const original = sources();
    const host = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => host.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1440, height: 960 },
      colorScheme: runtime === "node" ? "dark" : "light",
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const btn = (name) => page.getByRole("button", { name, exact: true }).last();
    const click = (name) => btn(name).click();
    const card = (name) => page.getByRole("article", { name, exact: true });
    const shot = async (label) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, runtime + "-iam-schema-" + label + ".png"),
        });
    };
    const base = "http://127.0.0.1:" + host.address().port + "/";
    await page.goto(base);
    await click("Open project");
    await click("Choose folder…");
    await btn("Review changes").waitFor({timeout:60000});
    const session = new URL(page.url()).hash;
    const schema = base + "?view=schema&module=users" + session;
    await page.goto(schema);
    await card("users").waitFor();
    await card("users").scrollIntoViewIfNeeded();
    if (await btn("Add field to users").count()) {
      await shot("before");
      await click("Add field to users");
      await btn("Manage users").waitFor();
    }
    assert.deepEqual(errors, []);
    for (const name of managed) {
      const entry = card(name);
      await checkIAMCard(entry, name);
      assert.equal(await entry.getByRole("button", { name: /^Configure / }).count(), 0);
    }
    await shot("after");
    // Reflowing the card lanes must neither drop focus nor trigger an
    // observer loop when the height changes within the same viewport.
    await btn("Manage users").focus();
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForFunction((narrow) => {
        const count = document.querySelectorAll(".diagram > .lane").length;
        return narrow ? count === 1 : count > 1;
      }, width === 320);
      assert.ok(await btn("Manage users").evaluate((el) => el === document.activeElement));
    }
    assert.deepEqual(errors, []);
    await btn("Manage users").press("Enter");
    await page.getByRole("heading", { name: "Users & authentication", exact: true }).waitFor();
    await page.goBack();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Manage users");
    await btn("Manage roles").press("Enter");
    await page.getByRole("heading", { name: "Roles & permissions", exact: true }).waitFor();
    await page.goBack();
    await click("Fields");
    await btn("Manage users").waitFor();
    assert.equal(await btn("Edit module").count(), 0);
    await click("Schema");
    const geometry = () => card("users").evaluate(n => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]);
    await btn("Resize users").waitFor();
    const initial = await geometry();
    await btn("Manage users").press("Shift+ArrowRight");
    await btn("Resize users").press("ArrowRight");
    assert.deepEqual(await geometry(), [initial[0] + 16, initial[1], initial[2] + 16, initial[3]]);
    await checkIAMCard(card("users"), "users");
    assert.equal(await page.locator(".draft-state").innerText(), "Project open");
    assert.deepEqual(sources(), original);
    await shot("personal-layout");
    await btn("Undo").press("Enter");
    await btn("Undo").press("Enter");
    assert.deepEqual(await geometry(), initial);
    assert.deepEqual(sources(), original);
    await click("Add relationship");
    const picker = async (name) =>
      page.getByRole("button", { name: new RegExp("^" + name + " · ") }).press("Enter");
    await picker("From module");
    const choices = page.getByRole("option");
    assert.deepEqual((await choices.allTextContents()).sort(), ["category", "ticket"]);
    await page.getByRole("option", { name: "ticket", exact: true }).press("Enter");
    await picker("To module");
    assert.ok((await choices.allTextContents()).includes("users"));
    await page.getByRole("option", { name: "category", exact: true }).press("Enter");
    await page.getByLabel("Field name", { exact: true }).fill("groupRef");
    await click("Add relationship");
    await btn("Configure ticket.groupRef").waitFor();
    await btn("Review changes").click({ timeout: 60000 });
    // This includes a full staged regeneration and a second source check.
    const failedReview=page.locator("dialog.source-review [role=alert]");
    await btn("Apply changes").or(failedReview).first().waitFor({timeout:60000});
    assert.equal(await failedReview.count(),0,(await failedReview.allTextContents()).join(" "));
    await btn("Apply changes").click({timeout:60000});
    await btn("Done").click({timeout:60000});
    await page.reload();
    await btn("Configure ticket.groupRef").waitFor();
    assert.deepEqual(sources(), original);
    await page.setViewportSize({ width: 320, height: 820 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await btn("Manage roles").focus();
    await shot("small");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
  });
}
