const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { browserType } = require("./fixture-engine.cjs");
const { sample, generate } = require("../fixtures/workflow-service.cjs");
const gui = require("../../gui/server");

function plain(module) {
  module.statuses = [];
  delete module.behavior;
}

async function inspect(page, scope, style) {
  const editor = page.locator("dialog.domain-form[open]").last();
  for (const [width, size, mode, forced] of [
    [1440, 100, "light", "none"], [768, 100, "dark", "none"],
    [768, 100, "light", "active"], [320, 200, "dark", "none"],
  ]) {
    await page.setViewportSize({ width, height: 825 });
    await page.emulateMedia({ colorScheme: mode, forcedColors: forced, reducedMotion: "reduce" });
    await page.evaluate(size => { document.documentElement.style.fontSize = size + "%"; }, size);
    const footer = editor.locator("footer button:visible").last();
    await footer.focus();
    await footer.evaluate(b => b.scrollIntoView({ block: "nearest" }));
    await footer.click({ trial: true });
    const result = await editor.evaluate(dialog => {
      const actions = [...dialog.querySelectorAll("footer button")].filter(b => b.offsetWidth);
      const last = actions.at(-1);
      const bounds = last.getBoundingClientRect();
      const frame = dialog.getBoundingClientRect();
      const style = getComputedStyle(last);
      const focus = Math.max(5, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
      return {
        fits: dialog.scrollWidth <= dialog.clientWidth + 2 &&
          document.documentElement.scrollWidth <= innerWidth + 2 &&
          actions.every(node => node.scrollWidth <= node.clientWidth + 2),
        visible: bounds.top - focus >= Math.max(0, frame.top + 1) &&
          bounds.bottom + focus <= Math.min(innerHeight, frame.bottom - 1) && document.activeElement === last,
        aligned: actions.every(node => node.offsetTop !== last.offsetTop || node.offsetHeight === last.offsetHeight),
      };
    });
    assert.deepEqual(result, { fits: true, visible: true, aligned: true }, style + " at " + width);
    if (forced === "active" && await page.evaluate(() => matchMedia("(forced-colors: active)").matches)) {
      const dividers = await page.evaluate(() => {
        const dialog = [...document.querySelectorAll("dialog[open]")].at(-1);
        return [document.querySelector(".domain-permissions section > header"),
          dialog.querySelector("header"), dialog.querySelector("footer")].map((node, index) => {
          const style = getComputedStyle(node, index === 2 ? "::before" : "::after");
          return style.height === "1px" && style.left === "0px" && style.right === "0px" &&
            style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.pointerEvents === "none";
        });
      });
      assert.deepEqual(dividers, [true, true, true], "Forced colors preserve the card and dialog dividers.");
    }
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE,
        [scope, style, width, forced === "active" ? "forced" : mode].join("-") + ".png") });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light", forcedColors: "none", reducedMotion: "reduce" });
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
}

for (const [kind, existing] of [["creator", true], ["assigned", false]]) {
  test("node record access preserves " + kind + " scope through review and source generation", async t => {
    const project = existing ? await generate(t, "node", plain) : null;
    let session;
    const capture = t.mock.method(console, "log", value => {
      const match = String(value).match(/#project=([a-f0-9-]+)/);
      if (match) session = match[1];
    });
    const host = await gui({ port: "0", project: project?.root, chooseFolder: null });
    capture.mock.restore();
    t.after(async () => { host.close(); await once(host, "close"); });
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.name));
    if (project) assert.ok(session);
    else await page.addInitScript(design => {
      if (location.protocol === "http:" && !localStorage.getItem("kimepop.design.1"))
        localStorage.setItem("kimepop.design.1", JSON.stringify(design));
    }, await sample("node"));
    const origin = "http://127.0.0.1:" + host.address().port + "/";
    await page.goto(origin + "?view=permissions&module=claim" + (session ? "#project=" + session : ""))
      .catch(() => { throw Error("Could not open the synthetic console"); });
    page.setDefaultTimeout(12000);
    const btn = (name, root = page) => root.getByRole("button", { name, exact: true }).last();
    const dialog = page.locator("dialog[open]").last();
    const edit = btn("Edit record access");
    await btn("Edit read permission").waitFor();
    assert.equal(await edit.count(), 1, "Expose native Node record access on the permissions page.");
    if (existing) {
      await btn("Edit read permission").press("Enter");
      await inspect(page, kind, "permission");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    }
    await edit.press("Enter");
    const label = existing ? "Limit records to their creator" : "Limit cases to their creator and assigned staff";
    const option = dialog.getByRole("checkbox", { name: label, exact: true });
    assert.equal(await option.isChecked(), false);
    await option.press("Space");
    await page.keyboard.press("Escape");
    await btn("Keep editing", dialog).click();
    assert.equal(await option.isChecked(), true);
    if (!project) {
      await dialog.getByText(/claim:assigned:<record ID>/).first().waitFor();
      assert.match(await dialog.innerText(), /OpenID Connect.*Environment.*multifactor/i);
    }
    await inspect(page, kind, "editor");
    await btn("Review access", dialog).press("Enter");
    await btn("Apply access", dialog).waitFor();
    await inspect(page, kind, "review");
    await btn("Apply access", dialog).click();
    const title = page.getByText(existing ? "Creator only" : "Creator and assigned staff", { exact: true }).first();
    await title.waitFor();
    if (project) {
      const source = () => project.workspace.read().design.modules[0].behavior?.recordScope;
      const policy = path.join(project.root, "src/modules/claim/policies/claim.policy.js");
      const original = fs.readFileSync(policy);
      assert.equal(source(), undefined);
      await btn("Review changes").click();
      await btn("Apply changes", dialog).click({ timeout: 90000 });
      await dialog.getByText("Changes applied", { exact: true }).waitFor({ timeout: 90000 });
      assert.equal(source(), kind);
      assert.deepEqual(fs.readFileSync(policy), original);
      await page.keyboard.press("Escape");
      await page.reload();
      await title.waitFor();
      assert.equal(await edit.count(), 0, "A saved restriction cannot be widened with a checkbox.");
      const runtime = path.join(project.root, "src/core/db/recordScope.js");
      const bytes = fs.readFileSync(runtime);
      fs.unlinkSync(runtime);
      try {
        await page.reload();
        await page.getByText("Regeneration required", { exact: true }).waitFor();
        assert.equal(await title.count(), 0);
      } finally {
        fs.writeFileSync(runtime, bytes);
      }
      await page.reload();
      await title.waitFor();
    } else {
      await page.reload();
      await title.waitFor();
      const writes = [];
      page.on("response", response => {
        if (new URL(response.url()).pathname === "/generate") writes.push(response.status());
      });
      const download = page.waitForEvent("download", { timeout: 90000 }).catch(() => null);
      await btn("Generate project").click();
      try {
        await btn("Download again", dialog).waitFor({ timeout: 30000 });
      } catch {
        throw Error("Generation did not finish. HTTP statuses " + JSON.stringify(writes) +
          ", client errors " + JSON.stringify(errors));
      }
      const result = await download;
      assert.ok(result, "A successful generation must provide a downloadable archive.");
      const files = require("fflate").unzipSync(fs.readFileSync(await result.path()));
      assert.deepEqual(writes, [200]);
      const code = suffix => {
        const matches = Object.keys(files).filter(name => name.endsWith(suffix));
        assert.equal(matches.length, 1, suffix);
        return new TextDecoder().decode(files[matches[0]]);
      };
      assert.match(code("claim.spec.js"), /"recordScope": "assigned"/);
      assert.match(code("db/recordScope.js"), /workflow:human/);
    }
    assert.deepEqual(errors, []);
  });
}
