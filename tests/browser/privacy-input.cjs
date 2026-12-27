const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { service, samples, register } = require("../fixtures/privacy-input.cjs");
const { runtimes, fixture } = require("../fixtures/privacy-inventory.cjs");

const timeout = 150000;
const approval = "I have approval for this tenant and purpose.";
const b = (scope, name) => scope.getByRole("button", { name, exact: true });

async function session(t, runtime = "go") {
  const ctx = runtime === "go" ? await service(t) : await fixture(t, runtime);
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(15000);
  if (process.env.KP_PRIVACY_AXE) await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
  const errors = [];
  const requests = [];
  const downloads = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("download", (d) => downloads.push(d));
  page.on("request", (r) => {
    if (!r.url().endsWith("/source/privacy")) return;
    const body = r.postDataJSON();
    if (body?.action !== "inventory") requests.push(body);
  });
  const origin = ctx.gui.origin;
  const open = () => page.goto(origin + "/?view=privacy#project=" + ctx.gui.session);
  await open();
  await b(page, "Generate test data").waitFor();
  const trigger = b(page, "Review a file");
  const dialog = page.getByRole("dialog", { name: "Review a file", exact: true });
  async function choose(label, value, keyboard = false) {
    const trigger = dialog.getByRole("button", { name: new RegExp("^" + label + " ·") });
    if (keyboard) await trigger.press("Enter");
    else await trigger.click();
    const item = dialog.getByRole("option", { name: value, exact: true });
    if (keyboard) await item.press("Enter");
    else await item.click();
    assert.equal(await trigger.getAttribute("aria-label"), label + " · " + value);
    assert.ok(await trigger.evaluate((node) => document.activeElement === node));
  }
  const shot = async (suffix) => {
    if (!process.env.KP_EVIDENCE) return;
    fs.mkdirSync(process.env.KP_EVIDENCE, { recursive: true });
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "privacy-file-" + suffix + ".png") });
  };
  const consent = dialog.getByRole("checkbox", { name: approval });
  async function upload(data, name = "sample.json", mimeType = "application/json") {
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      b(dialog, "Choose JSON file").press("Enter"),
    ]);
    assert.equal(chooser.isMultiple(), false);
    await chooser.setFiles({
      name,
      mimeType,
      buffer: Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data)),
    });
  }
  async function output(action) {
    const before = requests.length;
    await consent.check();
    await b(dialog, "Run report").press("Enter");
    const download = b(dialog, "Download JSON");
    await download.waitFor();
    assert.equal(requests.length, before + 1);
    const request = requests.at(-1);
    assert.equal(request.action, action);
    assert.equal(request.approved, true);
    assert.equal(request.module, "survey");
    assert.equal(request.revision, ctx.revision);
    assert.equal(Object.hasOwn(request, "key"), false);
    assert.equal(JSON.stringify(request).includes("sample.json"), false);
    const [artifact] = await Promise.all([page.waitForEvent("download"), download.click()]);
    assert.equal(artifact.suggestedFilename(), "survey-" + action + ".json");
    assert.match(await dialog.innerText(), /Download requested for survey-/);
    const rows = JSON.parse(fs.readFileSync(await artifact.path(), "utf8"));
    assert.equal(requests.length, before + 1);
    return rows;
  }
  return {
    ...ctx,
    page,
    errors,
    requests,
    downloads,
    trigger,
    dialog,
    choose,
    shot,
    consent,
    upload,
    output,
  };
}

test(
  "Node privacy keeps native sample export and omits unsupported file operations",
  { timeout },
  async (t) => {
    const { trigger, page } = await session(t, "node");
    assert.equal(await trigger.count(), 0);
    await b(page, "Generate test data").press("Enter");
    await b(page, "Download JSON").waitFor();
  },
);

if (runtimes.includes("go")) {
  test(
    "Go privacy downloads all five saved-module reports with explicit approval and without a browser key",
    { timeout },
    async (t) => {
      const {
        page,
        trigger,
        dialog,
        choose,
        upload,
        errors,
        output,
        gui,
        revision,
        requests,
        consent,
        shot,
      } = await session(t);
      const filter = page.getByRole("searchbox", { name: "Search fields" });
      await filter.fill("claim.title");
      await shot("1440");
      await trigger.press("Enter");
      await choose("Module", "survey", true);
      await upload(samples);
      assert.equal(requests.length, 0);
      await shot("discover");
      assert.deepEqual(await output("discover"), [
        { field: "memo", classification: "unclassified", detectors: ["email"] },
      ]);
      await choose("Operation", "Count groups");
      assert.ok(!(await consent.isChecked()));
      await choose("Subject", "member");
      await choose("Category", "district");
      assert.deepEqual(await output("anonymize"), [{ district: "north", count: 5 }]);
      await choose("Operation", "Release categories");
      await choose("Subject", "member");
      for (const name of ["district", "active"]) {
        const box = dialog.getByRole("checkbox", { name, exact: true });
        if (!(await box.isChecked())) await box.check();
      }
      await shot("release");
      assert.deepEqual(
        await output("release"),
        Array.from({ length: 5 }, () => ({ district: "north", active: true })),
      );
      await choose("Operation", "Pseudonymize values");
      await dialog.getByText(/only within this file/).waitFor();
      const pseudonyms = await output("pseudonymize");
      assert.ok(pseudonyms[0].member === pseudonyms[6].member);
      assert.ok(!JSON.stringify(pseudonyms).includes("sample-"));
      await choose("Operation", "Check processing register");
      await b(dialog, "Remove file").click();
      await upload(register);
      const rows = await output("register");
      assert.deepEqual(rows[0].activity, register[0]);
      assert.equal(requests.length, 5);
      for (const request of requests)
        assert.ok(
          request.input ===
            Buffer.from(JSON.stringify(request.action === "register" ? register : samples)).toString(
              "base64",
            ),
        );
      await b(dialog, "Done").click();
      await dialog.waitFor({ state: "detached" });
      assert.ok(await trigger.evaluate((node) => node === document.activeElement));
      assert.equal(await filter.inputValue(), "claim.title");
      await trigger.click();
      assert.equal(await dialog.getByText("sample.json").count(), 0);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal((await gui.request("/project")).revision, revision);
      assert.deepEqual(errors, []);
    },
  );

  test(
    "Go privacy preserves a file on validation errors and canceled dismissal and rejects stale results",
    { timeout },
    async (t) => {
      const { page, trigger, dialog, choose, upload, errors, requests, downloads, consent, file } =
        await session(t);
      await trigger.press("Enter");
      await choose("Module", "claim");
      await choose("Operation", "Check processing register");
      await dialog.getByText(/hidden fields/).waitFor();
      assert.ok(await b(dialog, "Run report").isDisabled());
      await choose("Module", "survey");
      await choose("Operation", "Count groups");
      await choose("Subject", "member");
      await choose("Category", "district");
      const alert = dialog.getByRole("alert");
      const run = b(dialog, "Run report");
      await upload(samples, "sample.csv", "text/csv");
      await alert.getByText(/JSON file/).waitFor();
      await upload(Buffer.alloc((8 << 20) + 1));
      await alert.getByText(/8 MiB/).waitFor();
      await upload(samples);
      assert.equal(await alert.count(), 0);
      const amount = dialog.getByRole("spinbutton", { name: "Minimum group size" });
      await amount.fill("4");
      await consent.check();
      await run.click();
      await alert.getByText(/5 to 10,000/).waitFor();
      assert.ok(await amount.evaluate((n) => document.activeElement === n));
      await amount.fill("6");
      assert.equal(await alert.count(), 0);
      assert.equal(requests.length, 0);
      await page.keyboard.press("Escape");
      await b(page, "Keep editing").click();
      assert.equal(await amount.inputValue(), "6");
      assert.match(await dialog.innerText(), /sample\.json/);
      assert.ok(await amount.evaluate((n) => document.activeElement === n));
      const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, history.state]));
      assert.ok(!/sample\.json|privateSample|sample@example/.test(stored));
      await consent.check();
      await run.click();
      await dialog.getByText(/No groups/).waitFor();
      await b(dialog, "Remove file").click();
      assert.equal(await b(dialog, "Download JSON").count(), 0);
      assert.ok(await consent.isHidden());
      assert.equal(await dialog.locator('input[aria-label="' + approval + '"]').isChecked(), false);
      await upload([...samples, { ...samples[0], district: "south" }]);
      await consent.check();
      await run.click();
      await alert.getByText(/consistent/).waitFor();
      assert.match(await dialog.innerText(), /sample\.json/);
      assert.equal(await amount.inputValue(), "6");
      await b(dialog, "Remove file").click();
      await upload(samples);
      await consent.check();
      fs.appendFileSync(file, "\n");
      await run.click();
      await alert.getByText(/source changed/i).waitFor();
      assert.deepEqual(downloads, []);
      assert.equal(requests.length, 3);
      await b(dialog, "Cancel").click();
      await b(page, "Discard changes").click();
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual(errors, []);
    },
  );
}

if (runtimes.includes("go")) {
  test(
    "Go privacy fits short screens with enlarged text and restores focus after picker, file and action changes",
    { timeout },
    async (t) => {
      const { page, trigger, dialog, choose, upload, errors, consent, shot } = await session(t);
      await trigger.click();
      await choose("Module", "survey");
      await choose("Operation", "Release categories");
      await choose("Subject", "member");
      await dialog.getByRole("checkbox", { name: "district" }).check();
      await upload(samples, "synthetic-" + "approved".repeat(8) + ".json");
      await consent.check();
      for (const [width, height, scale, theme] of [
        [1440, 920, 100, "light"],
        [768, 800, 100, "dark"],
        [320, 700, 200, "light"],
        [320, 480, 200, "forced"],
      ]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({
          colorScheme: theme === "dark" ? "dark" : "light",
          forcedColors: theme === "forced" ? "active" : "none",
        });
        await page.evaluate((size) => (document.documentElement.style.fontSize = size + "%"), scale);
        const operation = dialog.getByRole("button", { name: /^Operation ·/ });
        await operation.evaluate((n) => n.scrollIntoView({ block: "center" }));
        await operation.press("Enter");
        const option = dialog.getByRole("option", { selected: true });
        await option.waitFor();
        assert.equal(await option.count(), 1);
        const list = dialog.getByRole("listbox");
        const bounds = await list.boundingBox();
        assert.ok(
          bounds.x >= 0 &&
            bounds.x + bounds.width <= width + 1 &&
            bounds.y >= 0 &&
            bounds.y + bounds.height <= height + 1,
        );
        await shot(width + "-" + theme + "-picker");
        await page.keyboard.press("Escape");
        assert.ok(await operation.evaluate((node) => node === document.activeElement));
        const buttons = dialog.locator("footer button:visible");
        const heights = await buttons.evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().height),
        );
        assert.equal(heights.length, 2);
        assert.ok(
          heights[0] > 0 && heights[0] === heights[1],
          width + " px footer heights " + heights.join(", "),
        );
        assert.ok(
          await dialog.evaluate((d) => {
            const body = d.querySelector(".body");
            return (
              getComputedStyle(body).overflowY !== "visible" ||
              body.getBoundingClientRect().top + body.scrollHeight <=
                d.querySelector("footer").getBoundingClientRect().top + 1
            );
          }),
          "The footer must start after the last visible body content",
        );
        const failures = await dialog.evaluate((d) =>
          [d, ...d.querySelectorAll("header,.body,footer,button,label,p,fieldset,legend")]
            .filter((n) => n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 1)
            .map((n) => n.tagName + "." + n.className + " " + n.scrollWidth + "/" + n.clientWidth),
        );
        assert.deepEqual(failures, []);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await b(dialog, "Run report").evaluate((n) => n.scrollIntoView({ block: "center" }));
        await shot(width + "-" + theme + "-footer");
        if (process.env.KP_PRIVACY_AXE && theme !== "forced") {
          const issues = await page.evaluate(async () =>
            (
              await axe.run(".privacy-input", {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              })
            ).violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
          );
          assert.deepEqual(issues, []);
        }
      }
      await b(dialog, "Run report").click();
      await b(dialog, "Download JSON").waitFor();
      assert.ok(
        await b(dialog, "Download JSON").evaluate((n) => {
          const box = n.getBoundingClientRect();
          return box.height > 0 && box.top >= 0 && box.bottom <= innerHeight;
        }),
        "The result and its download action stay reachable together",
      );
      await shot("320-forced-ready");
      await b(dialog, "Remove file").click();
      assert.ok(await b(dialog, "Choose JSON file").evaluate((n) => n === document.activeElement));
      assert.deepEqual(errors, []);
    },
  );

  test(
    "Go privacy stops a pending read, ignores its late result and never downloads without a request",
    { timeout },
    async (t) => {
      const { page, trigger, dialog, choose, upload, requests, downloads, errors, consent } =
        await session(t);
      await trigger.click();
      await choose("Module", "survey");
      await upload(samples);
      let release, received;
      const waiting = new Promise((resolve) => (release = resolve));
      const delivery = new Promise((resolve) => (received = resolve));
      await page.route("**/source/privacy", async (route) => {
        const response = await route.fetch();
        received(response.status());
        await waiting;
        await route.fulfill({ response }).catch(() => {});
      });
      try {
        await consent.check();
        await b(dialog, "Run report").click();
        assert.equal(await delivery, 200);
        await b(dialog, "Stop").click();
        await dialog.getByText(/Stopped/).waitFor();
        assert.ok(await consent.isChecked());
        assert.match(await dialog.innerText(), /sample\.json/);
      } finally {
        release();
      }
      await page.unrouteAll({ behavior: "wait" });
      assert.equal(await b(dialog, "Download JSON").count(), 0);
      await b(dialog, "Run report").click();
      await b(dialog, "Download JSON").waitFor();
      assert.equal(requests.length, 2);
      assert.deepEqual(downloads, []);
      assert.deepEqual(errors, []);
    },
  );
}

if (runtimes.includes("go"))
  test("Go privacy keeps group errors next to the active field on short screens", { timeout }, async (t) => {
    const { page, trigger, dialog, choose, upload, consent, shot } = await session(t);
    await page.setViewportSize({ width: 320, height: 480 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await trigger.click();
    await choose("Module", "survey");
    await choose("Operation", "Count groups");
    await choose("Category", "active");
    await choose("Subject", "member");
    const amount = dialog.getByRole("spinbutton", { name: "Minimum group size", exact: true });
    await amount.fill("1");
    await upload(samples);
    await consent.check();
    await b(dialog, "Run report").click();
    await dialog.getByRole("alert").waitFor();
    await shot("320-field-warning");
    assert.ok(
      await amount.evaluate((n) => {
        const label = n.closest("label");
        const error = document.getElementById(n.getAttribute("aria-errormessage"));
        const inside = (node) =>
          node && node.getBoundingClientRect().top >= 0 && node.getBoundingClientRect().bottom <= innerHeight;
        return document.activeElement === n && [label, n, error].every(inside);
      }),
    );
    await amount.fill("5");
    assert.equal(await dialog.getByRole("alert").count(), 0);
    assert.equal(await amount.getAttribute("aria-invalid"), null);
    await consent.check();
    await b(dialog, "Run report").click();
    await b(dialog, "Download JSON").waitFor();
  });
