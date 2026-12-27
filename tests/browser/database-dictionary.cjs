const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { fixture } = require("../fixtures/database-review.cjs");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
const project = require("../../gui/project");

async function prepare(t, runtime) {
  const { root, cli, run } = fixture(t, runtime, "index-pair", "sqlite");
  const { field } = await import("../../gui/web/design.mjs");
  const workspace = project(root, cli);
  const { design, revision } = workspace.read();
  const survey = design.modules.find((m) => m.name === "crmSurvey");
  const record = design.modules.find((m) => m.name === "crmRecord");
  record.fields.push(...Array.from({ length: 27 }, (_, i) => field("metric" + i, "integer")));
  survey.fields.push({
    ...field("lines", "object"), array: true,
    properties: [
      { ...field("detail", "object"), properties: [field("sku", "string"), field("size", "integer")] },
      ...Array.from({ length: 26 }, (_, i) => field("option" + i, "boolean")),
    ],
  });
  survey.fields.push({ ...field("price", "decimal", true), arg: "12,2" }, { ...field("total", "decimal"), arg: "14,2" });
  survey.behavior = {
    ...survey.behavior,
    indexes: [{ fields: { rating: -1, code: 1 }, options: { unique: true } }],
    computed: { total: { op: "multiply", args: ["rating", "price"], rounding: "exact", version: 1 } },
  };
  workspace.apply((await workspace.review(revision, design)).id);
  const go = runtime === "go";
  const dir = path.join(root, go ? "internal" : "src", "modules", survey.name);
  const spec = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith(go ? ".spec.json" : ".spec.js")));
  const raw = go ? JSON.parse(fs.readFileSync(spec)) : require(spec);
  raw.fields.confined = {
    type: "string", classification: "restricted", readPermission: "crmSurvey:inspect",
    writePermission: "crmSurvey:revise", mask: "redact",
  };
  raw.fields.displayAlias = { type: "string", default: "fixtureDefault" };
  fs.writeFileSync(spec, (go ? "" : "module.exports = ") + JSON.stringify(raw, null, 2) + (go ? "\n" : ";\n"));
  run(["generate"]);
  return { root, workspace, before: workspace.read().revision };
}

for (const runtime of ["node", "go"]) test(
  runtime + " dictionary traces public paths, exact dependencies and return focus without database writes",
  { skip: runtime === "go" && !process.env.KIMEPOP_GO, timeout: 90000 },
  async (t) => {
    const { root, workspace, before } = await prepare(t, runtime);
    const previous = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
    t.after(() => previous === undefined ? delete process.env.KIMEPOP_GUI_HOME : process.env.KIMEPOP_GUI_HOME = previous);
    const service = await host({ port: "0", chooseFolder: async () => root });
    t.after(() => service.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10000);
    const origin = "http://127.0.0.1:" + service.address().port;
    const chosen = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
    assert.equal(chosen.status(), 200);
    const { session } = await chosen.json();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (r.method() !== "POST") return;
      if (url.pathname === "/database") {
        if (!["read", "migration-history"].includes(r.postDataJSON().action)) errors.push("database action");
      } else if (["/apply", "/fields", "/indexes", "/generate", "/migration"].some((p) => url.pathname.startsWith(p)))
        errors.push("unexpected write or plan");
    });
    const search = page.getByRole("searchbox", { name: "Search dictionary" });
    const section = page.locator("section").filter({ has: search }).last();
    const drawer = page.locator("dialog[open]").last();
    const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
    const inspect = (name) => button("Dependencies for " + name, section);
    const focus = async (target) => {
      await target.waitFor();
      await page.waitForFunction((el) => el === document.activeElement, await target.elementHandle(), { timeout: 4000 });
    };
    const capture = async (label, layer = section) => {
      assert.doesNotMatch(await layer.innerText(), /confined|fixtureDefault|crmSurvey:inspect|crmSurvey:revise/);
      if (process.env.KP_EVIDENCE) await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, runtime + "-dictionary-" + label + ".png"),
      });
      assert.deepEqual(await layer.evaluate((el) => [document.documentElement, el, ...el.querySelectorAll(".data-row,header,button,.dictionary-detail,.data-actions")]
        .filter((node) => node.clientWidth < node.scrollWidth - 1)
        .map((node) => [node.tagName, node.className, node.clientWidth, node.scrollWidth])), [], "No clipping in " + label);
      assert.ok(await layer.evaluate((el) => [...el.querySelectorAll(".data-actions")].every((group) => {
        const controls = [...group.querySelectorAll("button")].map((node) => node.getBoundingClientRect());
        return controls.every((a) => controls.every((b) => a.top !== b.top || a.height === b.height));
      })), "Equal-height sibling actions in " + label);
    };
    await page.goto(origin + "/?view=migrations#project=" + session);
    await search.waitFor();
    assert.match(await section.innerText(), /Saved source/);
    assert.ok(await section.locator(".data-list").evaluate((e) => e.scrollHeight <= e.clientHeight + 1),
      "Only the main editor should scroll when paging fields");
    await search.fill("crmSurvey.lines.detail.size");
    assert.equal(await section.locator(".dictionary-controls [aria-live]").textContent(), "1 field");
    await section.locator(".dictionary-controls").evaluate((el) => el.scrollIntoView({ block: "center" }));
    if (process.env.KP_EVIDENCE) await capture("nested");
    assert.equal(await section.locator(".data-row").count(), 1, "Nested property is searchable");
    await button("Open crmSurvey.lines.detail.size", section).press("Enter");
    await page.waitForURL((u) => u.searchParams.get("module") === "crmSurvey");
    assert.equal(await page.evaluate(() => document.activeElement.value), "size");
    await page.goBack();
    await focus(button("Open crmSurvey.lines.detail.size", section));
    assert.equal(await search.inputValue(), "crmSurvey.lines.detail.size");
    await inspect("crmSurvey.lines.detail.size").click();
    assert.match(await drawer.innerText(), /Parent object/);
    await button("Open crmSurvey.lines.detail", drawer).press("Enter");
    await page.waitForURL((u) => u.searchParams.get("module") === "crmSurvey");
    assert.equal(await page.evaluate(() => document.activeElement.value), "detail");
    await page.goBack();
    await focus(inspect("crmSurvey.lines.detail.size"));
    await search.fill("crmSurvey.lines");
    await inspect("crmSurvey.lines").click();
    assert.ok(await drawer.getByRole("region", {name:"Nested properties"}).count());
    assert.ok(await drawer.locator(".dictionary-heading").evaluate((header) => {
      const [title, actions] = [...header.children].map((e) => e.getBoundingClientRect());
      return Math.abs(title.top + title.height / 2 - actions.top - actions.height / 2) <= 1;
    }), "Available header space should fit the pager");
    assert.equal(await drawer.locator(".data-row").count(), 25);
    assert.ok(await drawer.locator(".data-list").evaluate((e) => e.scrollHeight <= e.clientHeight + 1));
    await button("Next", drawer).press("Enter");
    await focus(button("Previous", drawer));
    assert.equal(await drawer.locator(".data-row").count(), 2);
    assert.match(await drawer.innerText(), /26–27 of 27/);
    await capture("nested-page-2", drawer);
    await button("Previous", drawer).click();
    await focus(button("Next", drawer));
    assert.equal(await drawer.locator(".data-row").count(), 25);
    await page.keyboard.press("Escape");
    await focus(inspect("crmSurvey.lines"));
    await search.fill("crmSurvey.displayAlias");
    await inspect("crmSurvey.displayAlias").click();
    assert.match(await drawer.innerText(), /No public dependencies/);
    await capture("empty", drawer);
    await page.keyboard.press("Escape");
    await focus(inspect("crmSurvey.displayAlias"));
    for (const hidden of ["confined", "fixtureDefault", "crmSurvey:revise"]) {
      await search.fill(hidden);
      assert.equal(await section.locator(".data-row").count(), 0);
    }
    await search.fill("record");
    await button("Next fields", section).click();
    const link = inspect("crmSurvey.recordId");
    await link.scrollIntoViewIfNeeded();
    await capture("page-2");
    const beforeScroll = await page.locator("#editor").evaluate((e) => e.scrollTop);
    await link.press("Enter");
    await drawer.getByText("References crmRecord", { exact: true }).waitFor();
    await capture("target", drawer);
    await button("Open crmRecord module", drawer).click();
    await page.waitForURL((u) => u.searchParams.get("module") === "crmRecord");
    await page.goBack();
    await focus(link);
    assert.equal(await search.inputValue(), "record");
    assert.match(await section.innerText(), /26–/);
    assert.ok(Math.abs(await page.locator("#editor").evaluate((e) => e.scrollTop) - beforeScroll) <= 2);
    await search.fill("crmRecord.label");
    await inspect("crmRecord.label").click();
    await drawer.getByText("crmSurvey.recordId", { exact: true }).waitFor();
    await button("Open crmSurvey.recordId", drawer).press("Enter");
    await page.waitForURL((u) => u.searchParams.get("module") === "crmSurvey");
    assert.equal(await page.evaluate(() => document.activeElement.value), "recordId");
    await page.goBack();
    await focus(inspect("crmRecord.label"));
    await search.fill("crmSurvey.rating");
    await inspect("crmSurvey.rating").click();
    assert.match(await drawer.innerText(), /Unique index/);
    assert.match(await drawer.innerText(), /rating descending.*code ascending/);
    assert.match(await drawer.innerText(), /crmSurvey.total/);
    await capture("formula", drawer);
    await page.setViewportSize({ width: 768, height: 820 });
    await page.emulateMedia({ colorScheme: "dark" });
    await capture("dark", drawer);
    await page.setViewportSize({ width: 320, height: 520 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await page.emulateMedia({ forcedColors: "active" });
    await button("Open crmSurvey.total", drawer).focus();
    await capture("forced", drawer);
    await page.keyboard.press("Escape");
    await focus(inspect("crmSurvey.rating"));
    await page.waitForFunction(() => {
      const target = document.activeElement.getBoundingClientRect();
      const frame = document.querySelector("#editor").getBoundingClientRect();
      return target.top >= frame.top && target.bottom <= frame.bottom;
    }, null, { timeout: 2500 });
    await capture("narrow");
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await page.emulateMedia({ forcedColors:"none", colorScheme:"light" });
    await search.fill("crmRecord.metric1");
    await button("Open crmRecord.metric1", section).click();
    await page.waitForURL((u) => u.searchParams.get("module") === "crmRecord");
    assert.equal(await page.evaluate(() => document.activeElement.value), "metric1");
    await page.locator("input:focus").fill("metric100");
    await page.goBack();
    await search.waitFor();
    assert.equal(await search.inputValue(), "crmRecord.metric1");
    assert.match(await section.innerText(), /Draft · not applied/);
    assert.equal(await button("Open crmRecord.metric1", section).count(), 0);
    await inspect("crmRecord.metric100").click();
    assert.match(await drawer.innerText(), /Draft · not applied/);
    await capture("draft", drawer);
    await button("Close", drawer).click();
    await focus(inspect("crmRecord.metric100"));
    assert.deepEqual(errors, []);
    assert.equal(workspace.read().revision, before);
    assert.equal(fs.existsSync(path.join(root, "migrations")), false);
    const boundaries = await page.evaluate(async () => {
      const { dictionaryFields } = await import("/db-review.js");
      const value = (name, extra) => ({ name, type:"string", ...extra });
      const owner = { name:"claim", fields:[
        value("label", { options:{ default:"hiddenDefault" } }),
        value("remote", {type:"ref",arg:"foreignOnly"}),
        value("identity", {type:"ref",arg:"members"}),
        value("former", {type:"ref",arg:"doubled"}),
        value("confined"), value("passwordHint"), value("phrase", {type:"secret"}),
        value("signature",{type:"encrypted"}), value("cookie"), value("user_roles"),
        value("publicAlias", {type:"ref",arg:"account"}), value("excluded"),
        value("locked", { options:{sensitive:true} }),
        value("nested", {type:"object",properties:[value("concealed",{readPermission:"grant"})]}),
      ], lockedIndexes:["confined"], lockedColumns:["excluded"], behavior:{
        computed:{label:{args:["confined"]}}, indexes:[{fields:{label:1,confined:-1}}],
      } };
      const modules = [
        owner, {name:"foreignOnly",service:"elsewhere",fields:[value("other")]},
        {name:"claim",service:"elsewhere",fields:[value("peer")]},
        {name:"members",domain:"iam",fields:[value("other")]},
        {name:"doubled",fields:[value("one")]}, {name:"doubled",fields:[value("two")]},
      ];
      const rows = dictionaryFields({name:"local",modules});
      return {
        publicEntry:rows.some(row => row.name === "claim.label"),
        withheld:!/hiddenDefault|foreignOnly|elsewhere|peer|members|doubled|confined|passwordHint|locked|concealed|grant|phrase|signature|cookie|user_roles|excluded|account/.test(JSON.stringify(rows)),
      };
    });
    assert.deepEqual(boundaries, {publicEntry:true,withheld:true});
  },
);
