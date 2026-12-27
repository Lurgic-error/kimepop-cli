const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { loadSpec } = require("../utils/project");
const { normalizeSpec } = require("../utils/spec");

function cli(cwd, args) {
  const result = spawnSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
    cwd,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  return result;
}

function project(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-cli-naming-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, "catalog");
  const created = cli(temp, ["new", "catalog", "--db", "sqlite"]);
  assert.equal(created.status, 0, created.stderr);

  function run(...args) {
    const result = cli(root, args);
    assert.equal(result.status, 0, result.stderr);
  }
  function snapshot() {
    const hash = createHash("sha256");
    for (const name of fs.readdirSync(root, { recursive: true }).sort()) {
      const file = path.join(root, name);
      hash.update(name);
      if (fs.statSync(file).isFile()) hash.update(fs.readFileSync(file));
    }
    return hash.digest("hex");
  }
  function reject(reason, ...args) {
    const before = snapshot();
    const result = cli(root, args);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, reason);
    assert.equal(snapshot(), before, "rejected command changed the project");
  }
  function file(name, relative) {
    return path.join(root, "src/modules", name, relative);
  }
  function check(name, singular, plural, route) {
    const raw = loadSpec(file(name, singular + ".spec.js"));
    const { naming } = normalizeSpec(raw);
    assert.equal(naming.camelSingular, singular);
    assert.equal(naming.camelPlural, plural);
    assert.equal(raw.basePath, route.split("/").at(-1));
    assert.ok(fs.readFileSync(file(name, "_generated/schema.js"), "utf8").includes(singular + "Id"));
    assert.ok(fs.readFileSync(file(name, "docs/API.md"), "utf8").includes("/api/v1/" + route));
    assert.ok(fs.existsSync(file(name, "use-cases/list" + naming.plural + ".js")));
    return raw;
  }
  return { run, reject, file, check, snapshot };
}

test("uncountable module and child keep distinct plural routes after regeneration", (t) => {
  const { run, file, check, snapshot } = project(t);
  const blank = snapshot();
  run("m", "crmFeedback", "--dry-run");
  assert.equal(snapshot(), blank);
  run("m", "crmFeedback", "-f", "topic:string!");
  run("add-sub-module", "crmFeedback", "equipment", "-f", "label:string!");
  run("m", "box");
  function verify() {
    const parent = check("crmFeedback", "crmFeedback", "crmFeedbackEntries", "crm-feedback-entries");
    assert.equal(parent.plural, "crmFeedbackEntries");
    const child = check(
      "crmFeedback/equipment",
      "equipment",
      "equipmentEntries",
      "crm-feedback-entries/equipment-entries",
    );
    assert.equal(child.plural, "equipmentEntries");
    assert.equal(child.fields.crmFeedback.parent, true);
    assert.equal(check("box", "box", "boxes", "boxes").plural, undefined);
  }
  verify();
  const authored = file("crmFeedback", "use-cases/listCrmFeedbackEntries.js");
  fs.appendFileSync(authored, "\n// local customization\n");
  run("generate");
  verify();
  assert.match(fs.readFileSync(authored, "utf8"), /local customization/);
});

test("module naming respects explicit overrides and rejects ambiguous names without writes", (t) => {
  const { run, reject, file, check } = project(t);
  const ambiguous = /singular and plural are both/i;
  assert.throws(() => normalizeSpec({ name: "crmFeedback", fields: {} }), ambiguous);
  reject(ambiguous, "m", "crmFeedback", "--plural", "crmFeedback");
  reject(ambiguous, "m", "crmFeedback", "--singular", "crmFeedback");
  reject(ambiguous, "m", "crmFeedback", "--plural", "");
  run("add-module", "crmFeedback", "--plural", "crmReports");
  reject(ambiguous, "add-sub-module", "crmFeedback", "equipment", "--plural", "equipment");
  run("add-sub-module", "crmFeedback", "equipment", "--singular", "device");
  run("m", "news", "--singular", "article", "--plural", "news");
  run("m", "crmFeedback", "--force", "--plural", "otherReports");
  run("add-sub-module", "crmFeedback", "equipment", "--force", "--plural", "otherDevices");
  run("generate");
  const parent = check("crmFeedback", "crmFeedback", "crmReports", "crm-reports");
  check("crmFeedback/equipment", "device", "devices", "crm-reports/devices");
  check("news", "article", "news", "news");
  delete parent.plural;
  fs.writeFileSync(
    file("crmFeedback", "crmFeedback.spec.js"),
    "module.exports = " + JSON.stringify(parent) + ";\n",
  );
  reject(ambiguous, "m", "crmFeedback", "--force");
});

test("module naming rejects conflicting routes before writing", (t) => {
  const { run, reject, check } = project(t);
  run("m", "crmFeedbackEntry");
  reject(/crm-feedback-entries/, "m", "crmFeedback");
  reject(/crm-feedback-entries/, "m", "message", "--plural", "crmFeedbackEntries");
  reject(/crm-feedback-entries/, "m", "message", "--module-options", '{"basePath":"crm-feedback-entries"}');
  run("m", "crmFeedback", "--plural", "crmReports");
  run("add-sub-module", "crmFeedback", "equipmentEntry");
  reject(/crm-reports\/equipment-entries/, "add-sub-module", "crmFeedback", "equipment");
  run("m", "warehouse");
  run("add-sub-module", "warehouse", "equipment");
  reject(/warehouses\/equipment-entries/, "add-sub-module", "warehouse", "equipmentEntry");
  run("generate");
  check("warehouse/equipment", "equipment", "equipmentEntries", "warehouses/equipment-entries");
});
