// Exercise the actual generated service before assigning any credentials.
const fs = require("node:fs");
const path = require("node:path");
const { check, run } = require("./fixture.cjs");

module.exports = function prepare(engine, dir, env, cli) {
  const cwd = path.join(dir, "journal");
  const source = (...args) => run("Source " + args[0], cli, args, { cwd, env });
  const contains = (text, word) => check(text.includes(word), "Expected " + word + " in the migration review");
  run("Generate project", cli, ["new", "journal", "--db", engine], { cwd: dir, env });
  source("m", "ticket", "-f", "name:string!");
  const moduleDir = path.join(cwd, "internal/modules/ticket");
  const spec = path.join(moduleDir, "ticket.spec.json");
  const hook = path.join(moduleDir, "hooks.go");
  const authored = fs.readFileSync(hook, "utf8") + "\n// Keep the authored review rule.\n";
  fs.writeFileSync(hook, authored);
  const checkHook = () => check(fs.readFileSync(hook, "utf8") === authored, "Authored hook changed");
  function build(label, fields) {
    const module = JSON.parse(fs.readFileSync(spec, "utf8"));
    Object.assign(module.fields, fields);
    fs.writeFileSync(spec, JSON.stringify(module, null, 2) + "\n");
    source("generate");
    source("doctor");
    checkHook();
    const tests = run("Generated tests " + label, "go", ["test", "-count=1", "./..."], { cwd, env });
    check(/^ok\s+\S+\/internal\/modules\/ticket\b/m.test(tests), "Generated ticket tests missing");
    const binary = path.join(dir, label);
    run("Build generated " + label, "go", ["build", "-o", binary, "."], { cwd, env });
    return binary;
  }
  const first = build("v1", {
    name: { type: "string", required: true, unique: true },
    review: {
      type: "string", classification: "restricted",
      readPermission: "ticket:viewPrivate", writePermission: "ticket:changePrivate",
    },
  });
  contains(source("migrate", "diff"), "add ticket.name");
  source("migrate", "create", "initial", "--dry-run");
  check(!fs.existsSync(path.join(cwd, "migrations")), "Dry run wrote a migration");
  source("migrate", "create", "initial");
  contains(source("migrate", "plan"), "000001-initial");
  const upgrade = () => {
    // Restore the prior generated entry point from the supported legacy
    // signature. This is a source upgrade and never removes a live guard.
    const entry = path.join(cwd, "main.go");
    const current = fs.readFileSync(entry, "utf8");
    const previous = current.replace(
      "\tif err == nil {\n\t\terr = adapters.CheckSchema(startup, db, modules.All)\n\t}\n", "");
    check(current !== previous, "Generated schema guard missing");
    fs.writeFileSync(entry, previous);
    source("upgrade", "--allow-dirty", "--dry-run");
    check(fs.readFileSync(entry, "utf8") === previous, "Upgrade preview wrote the entry point");
    checkHook();
    source("upgrade", "--allow-dirty");
    check(fs.readFileSync(entry, "utf8") === current, "Upgrade did not restore schema guard");
    const second = build("v2", { label: { type: "string" } });
    contains(source("migrate", "diff"), "add ticket.label");
    source("migrate", "create", "label");
    contains(source("migrate", "rollback-plan"), "ticket.label");
    return second;
  };
  return { cwd, first, upgrade };
};
