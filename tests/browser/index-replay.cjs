const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("../fixtures/database-review.cjs");
const gui = require("../../gui/server");
const openSource = require("../../gui/project");

// Private synthetic generation only. Exclude the receipt directory itself
// from comparisons, but include hidden settings and every authored byte.
function files(root) {
  const out = {};
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name),
      rel = path.relative(root, file).replaceAll("\\", "/");
    if (entry.isDirectory() || rel.startsWith(".kimepop/.gui-backups/")) continue;
    assert.ok(entry.isFile());
    const stat = fs.statSync(file);
    out[rel] = [
      stat.mode & 0o777,
      stat.uid,
      stat.gid,
      createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
    ].join("/");
  }
  return out;
}
function delta(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
}
test(
  "a reviewed crmSurvey.rating index survives a conflict, a write, two generations and recovery from the real GUI backup",
  {
    skip: !process.env.KIMEPOP_GO,
    timeout: 240000,
  },
  async (t) => {
    const { root, cli, run } = fixture(t, "go", "comparison");
    const prefix = "internal/modules/crmSurvey/",
      spec = prefix + "crmSurvey.spec.json",
      gen = prefix + "module_gen.go",
      hook = prefix + "hooks.go";
    const docs = "docs/_generated/GUI.md";
    const get = (rel, dir = root) => fs.readFileSync(path.join(dir, rel), "utf8");
    const index = (dir = root) => JSON.parse(get(spec, dir)).fields.rating.index;
    const sql = (dir = root) => JSON.parse(run(["migrate", "diff", "--json"], { cwd: dir })).operations;
    fs.appendFileSync(
      path.join(root, hook),
      "\n// Local hand-written rating boundary. Never replace this file.\n",
    );
    const extension = get(hook),
      expectedDocs = get(docs);
    fs.unlinkSync(path.join(root, docs)); // exercise an incidental generated documentation refresh
    const project = openSource(root, cli),
      before = files(root),
      saved = project.read().revision;
    const original = sql();
    assert.equal(original.length, 219);
    assert.equal(original.filter((v) => v.operation === "Create index").length, 111);
    const home = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
    t.after(() => {
      if (home === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = home;
    });
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1807, height: 1315 },
      reducedMotion: "reduce",
      colorScheme: "dark",
    });
    page.setDefaultTimeout(24000);
    const errors = [],
      writes = [],
      routes = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      const route = new URL(r.url()).pathname;
      if (route === "/apply") writes.push(r.postDataJSON().id);
      if (r.method() === "POST" && ["/database", "/migration", "/migrate"].includes(route))
        routes.push(r.postDataJSON().action);
    });
    const origin = "http://127.0.0.1:" + server.address().port;
    const open = async () => {
      await page.goto("about:blank");
      const chosen = await page.request.post(origin + "/choose", { headers: { Origin: origin }, data: {} });
      assert.equal(chosen.status(), 200);
      const { session } = await chosen.json();
      await page.goto(origin + "/?view=schema&module=crmSurvey#project=" + session);
      const search = page.getByLabel("Search schema", { exact: true });
      await search.fill("crmSurvey.rating");
      await search.press("Enter");
      await field.waitFor();
    };
    const b = (name) => page.getByRole("button", { name, exact: true }).first(),
      click = (name) => b(name).click();
    const field = b("Edit crmSurvey.rating");
    const dialog = page.locator("dialog[open]").last();
    const shot = async (name) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "rating-" + name + ".png") });
    };
    const card = async (on) => {
      await field.scrollIntoViewIfNeeded();
      const visible = field.locator("small");
      await visible.waitFor();
      assert.equal((await visible.innerText()).includes("Indexed"), on);
      assert.equal((await field.getAttribute("aria-description")).includes("Indexed"), on);
      assert.ok(
        await visible.evaluate(
          (v) => v.clientHeight >= v.scrollHeight - 1 && v.clientWidth >= v.scrollWidth - 1,
        ),
        "The index indicator must be readable",
      );
    };
    const stage = async () => {
      await click("Edit crmSurvey.rating");
      await b("Advanced settings").press("Enter");
      await dialog.getByText("Indexed", { exact: true }).click();
      await click("Apply settings");
      await click("Done");
      await card(true);
    };
    const ratingDiff = [
      "- rating: integer · required · min 1 · max 5",
      "+ rating: integer · required · index · min 1 · max 5",
    ].join("\n");
    const trace = async (pending) => {
      const search = page.getByLabel("Search schema", { exact: true });
      await search.fill("crmSurvey.rating");
      await search.press("Enter");
      await b("Inspect selection").press("Enter");
      await dialog
        .getByText(/crmSurvey\.rating/)
        .first()
        .waitFor();
      assert.equal(await dialog.getByText("Pending edit", { exact: true }).count(), pending ? 1 : 0);
      await b("Changes").press("Enter");
      if (pending) {
        assert.match(await dialog.innerText(), /Indexed/);
        await shot("inspector");
      }
      await click("Generated code");
      await dialog.getByText("Proposed declaration", { exact: true }).waitFor({ timeout: 45000 });
      const code = await dialog.innerText();
      assert.ok(code.includes(spec) && code.includes(gen));
      assert.ok(code.includes(prefix + "module_gen_test.go"), "missing generated test path");
      const declaration = async (label) => {
        const fragment = await dialog.locator('pre[aria-label="' + label + ' declaration"]').textContent();
        return JSON.parse("{" + fragment + "}").rating;
      };
      const savedRating = { type: "integer", required: true, min: 1, max: 5 };
      assert.deepEqual(await declaration("Saved"), savedRating);
      assert.deepEqual(await declaration("Proposed"), pending ? { ...savedRating, index: true } : savedRating);
      if (pending) {
        // Generated Go previews contain only the approved field summary.
        assert.equal(await dialog.locator('pre[aria-label="Generated changes"]').textContent(), ratingDiff);
        await shot("declaration");
      } else assert.doesNotMatch(code, /"index": true/);
      await click("Migration plan");
      const plan = await dialog.innerText();
      assert.match(plan, /Saved plan\s+219/);
      assert.match(plan, pending ? /Draft plan\s+220/ : /Draft plan\s+219/);
      assert.match(plan, pending ? /Matching additions\s+1/ : /Matching additions\s+0/);
      if (pending) assert.match(plan, /CREATE INDEX.*rating.*crmSurvey/);
      else assert.doesNotMatch(plan, /CREATE INDEX/);
      await shot(pending ? "plan" : "undo");
      await page.keyboard.press("Escape");
      assert.ok(await b("Inspect selection").evaluate((node) => document.activeElement === node));
    };
    const review = async () => {
      const flight = page.waitForResponse((r) => r.url().endsWith("/review"), { timeout: 45000 });
      await click("Review changes");
      const response = await flight;
      assert.equal(response.status(), 200);
      await b("Apply changes").waitFor({ timeout: 45000 });
      const result = await response.json();
      assert.equal(result.delta.baseline, 219);
      assert.equal(result.delta.staged, 220);
      assert.equal(result.delta.added.length, 1);
      assert.equal(result.delta.removed.length, 0);
      assert.match(result.delta.added[0], /CREATE INDEX.*rating.*crmSurvey/);
      assert.ok((await dialog.innerText()).includes(saved.slice(0, 12)));
      assert.match(await dialog.innerText(), /\.gui-backups/);
      return result;
    };
    await open();
    await card(false);
    await shot("before");
    await stage();
    await shot("staged");
    await trace(true);
    const initial = await review();
    for (const p of [spec, gen, docs]) {
      const detail = dialog.locator("li details").filter({ hasText: p });
      await detail.locator("summary").press("Enter");
      if (p === docs) assert.match(await detail.innerText(), /Documentation refresh/);
      else {
        const diff = initial.files.find((f) => f.path === p).diff;
        if (p === gen) assert.equal(diff, ratingDiff);
        else assert.match(diff, /\+.*"index": true/);
        assert.equal(await detail.locator("pre").textContent(), diff);
      }
      await shot(p === gen ? "go-diff" : p === spec ? "definition" : "docs");
      await detail.locator("summary").press("Enter");
    }
    await click("Cancel");
    await card(true);
    await click("Undo");
    await card(false);
    await trace(false);
    assert.deepEqual(delta(before, files(root)), []);
    assert.equal(writes.length, 0);
    await stage();
    // A reserved backup destination must stop the write before any source
    // changes. Never overwrite a different recovery directory on a retry.
    const blocked = await review();
    const reserved = path.join(root, ".kimepop/.gui-backups", blocked.id);
    fs.mkdirSync(reserved, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(reserved, "keep"), "reserved\n", { flag: "wx", mode: 0o600 });
    await click("Apply changes");
    await dialog
      .getByText(/source files did not change/i)
      .first()
      .waitFor();
    await shot("blocked");
    await click("Keep editing");
    await card(true);
    assert.deepEqual(delta(before, files(root)), []);
    assert.equal(get("keep", reserved), "reserved\n");
    const conflict = await review();
    assert.deepEqual(conflict.files, initial.files);
    const note = path.join(root, "concurrent-note.txt");
    fs.writeFileSync(note, "Updated by a second operator\n", { flag: "wx" });
    await click("Apply changes");
    await dialog
      .getByText(/changed since review/i)
      .first()
      .waitFor();
    await shot("conflict");
    await click("Keep editing");
    await card(true);
    assert.deepEqual(delta(before, files(root)), ["concurrent-note.txt"]);
    assert.equal(index(), undefined);
    assert.equal(fs.readFileSync(note, "utf8"), "Updated by a second operator\n");
    fs.unlinkSync(note);
    const accepted = await review();
    assert.deepEqual(accepted.files, initial.files);
    assert.notEqual(conflict.id, accepted.id);
    await click("Apply changes");
    await dialog.getByText("Changes applied", { exact: true }).waitFor();
    await shot("saved");
    const folder = path.join(root, ".kimepop/.gui-backups", accepted.id);
    assert.equal(fs.statSync(folder).mode & 0o077, 0);
    assert.deepEqual(writes, [blocked.id, conflict.id, accepted.id]);
    assert.equal(new Set(writes).size, 3);
    assert.equal(get("keep", reserved), "reserved\n");
    assert.equal(index(), true);
    assert.equal(get(hook), extension);
    assert.equal(get(docs), expectedDocs);
    const updated = files(root),
      changed = delta(before, updated);
    assert.deepEqual(changed, accepted.files.map((f) => f.path).sort());
    assert.deepEqual(changed, [spec, gen, docs].sort());
    const next = sql();
    assert.equal(next.length, 220);
    const added = next.filter((v) => !original.some((x) => x.sql === v.sql));
    assert.deepEqual(
      added.map((v) => v.sql),
      accepted.delta.added,
    );
    assert.equal(added[0].module, "crmSurvey");
    assert.deepEqual(
      added[0].fields.map((v) => v.name),
      ["rating"],
    );
    assert.ok(!fs.existsSync(path.join(root, "migrations")));
    await page.keyboard.press("Escape");
    await open();
    await card(true);
    await shot("reopened");
    for (let i = 0; i < 2; i++) {
      run(["generate"]);
      assert.deepEqual(delta(updated, files(root)), []);
      assert.equal(get(hook), extension);
      assert.deepEqual(sql(), next);
    }
    require("node:child_process").execFileSync("go", ["test", "-mod=readonly", "-count=1", "./internal/modules/crmSurvey"], {
      cwd: root, timeout: 120000, stdio: "pipe",
      env: { PATH: process.env.PATH, HOME: require("node:os").homedir(), GOWORK: "off" },
    });
    // Follow the documented manual recovery route in a separate, disposable
    // project. Restore only named originals and compare against the exact tree.
    const copy = path.join(path.dirname(root), "replay", path.basename(root));
    fs.mkdirSync(path.dirname(copy), { mode: 0o700 });
    fs.cpSync(root, copy, { recursive: true, filter: (p) => path.basename(p) !== ".gui-backups" });
    const addedPaths = JSON.parse(get("added.json", folder));
    assert.deepEqual(addedPaths, [docs]);
    for (const p of [spec, gen]) {
      assert.equal(files(folder)[p], before[p]);
      fs.copyFileSync(path.join(folder, p), path.join(copy, p));
    }
    fs.unlinkSync(path.join(copy, docs));
    assert.deepEqual(delta(before, files(copy)), []);
    assert.equal(openSource(copy, cli).read().revision, saved);
    assert.equal(get(hook, copy), extension);
    assert.equal(index(copy), undefined);
    assert.deepEqual(sql(copy), original);
    assert.deepEqual(delta(updated, files(root)), []);
    assert.deepEqual(routes, []);
    assert.deepEqual(errors, []);
    t.diagnostic(
      "219 baseline operations and 111 indexes. One added rating index, three reviewed files. Backup collision and source conflict each stopped a write. Two no-op generations. Restored every original byte and mode in an isolated copy.",
    );
  },
);
