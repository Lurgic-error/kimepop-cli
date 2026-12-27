// A disposable, opt-in test for the catalogue and pilot designs. Only
// geometry, service declarations and catalogue requirements enter the builder.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { isDeepStrictEqual: same } = require("node:util");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { unzipSync } = require("fflate");
const { reference } = require("./reference-model.cjs");
const { verifyDomainFilters } = require("./reference-domains.cjs");
const check = (ok, why) => {
  if (!ok) throw Error(why);
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const root = path.resolve(__dirname, "../..");
const json = (bytes) => JSON.parse(Buffer.from(bytes).toString("utf8"));
const write = (file, value) =>
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
let step = "inputs";
async function run() {
  process.umask(0o077);
  const binary = process.env.KIMEPOP_GO;
  check(
    binary && path.isAbsolute(binary) && process.env.KIMEPOP_REFERENCE,
    "Set absolute KIMEPOP_GO and KIMEPOP_REFERENCE paths.",
  );
  const input = fs.realpathSync(process.env.KIMEPOP_REFERENCE);
  const tmp = fs.realpathSync(os.tmpdir());
  check(
    !tmp.startsWith(input + path.sep) && tmp !== input,
    "Choose a temporary directory outside the reference.",
  );
  const dir = fs.mkdtempSync(path.join(tmp, "kp-ref-review-"));
  fs.chmodSync(dir, 0o700);
  process.env.KIMEPOP_GUI_HOME = path.join(dir, "home");
  process.env.KIMEPOP_NODE_CLI = path.join(root, "bin/cli.js");
  const log = (name, details) => console.log(name, JSON.stringify(details));
  log("private", dir);
  const { design, split, counts, specHashes, matches, recheck } = await reference(input);
  const { readDesign } = await import("../../gui/web/design.mjs");
  log("recorded", counts);
  check(
    same(counts, {
      services: 11,
      domains: 37,
      groups: 10,
      paths: 339,
      operations: 343,
      gated: 53,
      pilot: 17,
      responses: 6052,
      previousResponses: 3095,
      scenarios: 2997,
      modules: 122,
    }),
    "Reference counts changed. Review the benchmark manually.",
  );
  const { chromium } = require("playwright");
  const host = require("../../gui/server");
  const server = await host({ port: "0", chooseFolder: null });
  const origin = "http://127.0.0.1:" + server.address().port;
  let browser;
  const record = { recorded: counts, cli: digest(fs.readFileSync(binary)), models: [] };
  try {
    browser = await chromium.launch();
    for (const [tag, model] of [
      ["workspace", design],
      ["domains", split],
    ]) {
      const out = path.join(dir, tag);
      fs.mkdirSync(out);
      const file = path.join(out, "design.kimepop.json");
      const a = model.architecture;
      const result = {
        name: tag,
        services: a.services.length,
        modules: model.modules.length,
        requirements: a.requirements.length,
      };
      record.models.push(result);
      const page = await browser.newPage({
        viewport: { width: 1807, height: 1315 },
        colorScheme: tag === "workspace" ? "dark" : "light",
        reducedMotion: "reduce",
      });
      const failures = [];
      page.on("pageerror", (e) => failures.push(e.name));
      page.setDefaultTimeout(18000);
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const download = async (name, where, timeout = 30000) => {
        const [file] = await Promise.all([page.waitForEvent("download", { timeout }), button(name).click()]);
        await file.saveAs(where);
      };
      step = tag + " open";
      await page.goto(origin + "/");
      await button("Open design").waitFor();
      await page
        .locator("#upload")
        .setInputFiles({
          name: "workspace.kimepop.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(model)),
        });
      await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await button("Architecture").press("Enter");
      const title = page.locator(".architecture-stage .graph-title");
      await title.getByText(a.project.name, { exact: true }).waitFor();
      await page.locator(".arch-node").first().waitFor();
      check((await page.locator(".arch-node").count()) === a.services.length, "Service count mismatch.");
      await page.screenshot({ path: path.join(out, "architecture.png") });
      const names = await page
        .locator(".arch-node")
        .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("aria-label")));
      check(same(new Set(names), new Set(a.services.map((s) => s.label))), "Service identities changed.");
      step = tag + " logical domains";
      result.domainMap = await verifyDomainFilters(page, model, out);
      step = tag + " export";
      await download("Save design", file);
      const exported = json(fs.readFileSync(file));
      check(
        same(exported.architecture, a) && same(exported.modules, readDesign(JSON.stringify(model)).modules),
        "Saved project differs after import.",
      );
      await page.reload();
      await title.getByText(a.project.name, { exact: true }).waitFor();
      const reopened = path.join(out, "reopened.json");
      await download("Save design", reopened);
      check(same(json(fs.readFileSync(reopened)), exported), "Project changed after reload.");
      result.reopened = true;
      step = tag + " generate";
      const where = path.join(out, "browser.zip");
      const started = performance.now();
      await download("Generate project", where, 240000);
      result.guiMs = Math.round(performance.now() - started);
      const files = unzipSync(fs.readFileSync(where));
      const prefix = model.name + "/";
      const ownership = json(files[prefix + "services.json"]).services;
      const saved = json(files[prefix + "project.kimepop.json"]);
      check(same(saved, a), "Persisted project metadata differs.");
      check(
        ownership.length === a.services.length &&
          new Set(ownership.map((s) => s.port)).size === a.services.length,
        "Generated membership or port mismatch.",
      );
      const changedSpecs = [];
      const generated = new Set();
      for (const service of ownership) {
        const names = model.modules
          .filter((m) => (m.service || model.name) === service.name)
          .map((m) => m.name);
        // Dependency order may differ from the display order.
        check(
          same(names.sort(), service.owns.slice().sort()) &&
            service.database === "postgres" &&
            service.runtime === "go" &&
            service.identity === false,
          "Service boundary changed.",
        );
        for (const name of names) {
          const p =
            prefix + "services/" + service.name + "/internal/modules/" + name + "/" + name + ".spec.json";
          check(files[p] && json(files[p]).name === name, "Generated module missing.");
          generated.add(name);
          check(matches(name, json(files[p])), "An endpoint, schema or workflow differs from source.");
          if (specHashes.get(name) !== digest(files[p])) changedSpecs.push(name);
        }
      }
      check(generated.size === model.modules.length, "A module was lost during generation.");
      result.byteIdenticalSpecs = generated.size - changedSpecs.length;
      result.equivalentSpecs = generated.size;
      log(step, result);
      step = tag + " report";
      await button("Close").click();
      await button("Project catalogue").click();
      await button("Documentation").click();
      await button("Prepare report").click();
      const output = path.join(out, "report.json");
      await download("Download JSON", output);
      const report = json(fs.readFileSync(output));
      check(
        report.counts.services === result.services &&
          report.counts.modules === result.modules &&
          report.rows.length === result.requirements &&
          report.rows.every((r) => r.verdict === "Not verified"),
        "Unverified requirements must remain open.",
      );
      check(
        same(new Set(report.rows.map((r) => r.id)), new Set(a.requirements.map((r) => r.id))),
        "Missing or duplicated report requirements.",
      );
      result.report = true;
      check(!failures.length, "Uncaught browser error.");
      await page.close();
      for (const [label, tool, args] of [
        ["go", binary, []],
        ["node", process.execPath, [process.env.KIMEPOP_NODE_CLI]],
      ]) {
        step = tag + " " + label + " build-design";
        const dest = path.join(out, label + ".zip"),
          before = performance.now();
        execFileSync(tool, args.concat("build-design", file, "-o", dest), {
          cwd: out,
          timeout: 240000,
          stdio: "pipe",
        });
        const compared = unzipSync(fs.readFileSync(dest));
        const extra = Object.keys(compared).filter((n) => !Object.hasOwn(files, n));
        const diff = Object.keys(files).filter(
          (n) => !Object.hasOwn(compared, n) || digest(files[n]) !== digest(compared[n]),
        );
        result[label] = {
          ms: Math.round(performance.now() - before),
          files: Object.keys(compared).length,
          extra: extra.length,
          different: diff.length,
        };
        log(step, result[label]);
        if (extra.length || diff.length) write(path.join(out, label + "-paths.json"), { extra, diff });
      }
      write(path.join(out, "review.json"), result);
    }
    record.unchangedReferenceFiles = recheck();
    write(path.join(dir, "result.json"), record);
    log("verified", record);
    check(
      record.models.every((m) => m.go.different + m.go.extra + m.node.different + m.node.extra === 0),
      "GUI and CLI file differences need review.",
    );
  } finally {
    if (browser) await browser.close();
    server.close();
    recheck();
  }
}
run().catch((e) => {
  console.error(
    "Failed stage",
    step,
    e.name,
    e.stack
      ?.split("\n")
      .find((s) => s.includes("reference-run.cjs"))
      ?.split("reference-run.cjs:")
      .at(-1)
      ?.slice(0, 13),
  );
  process.exitCode = 1;
});
