// Synthetic application. No customer names, source, data or credentials.
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const names = ["crmRecord", "crmEntry", "crmSurvey", "crmQueue", "crmStage", "crmVisit", "crmNotice",
  "crmGroup", "crmTag", "crmTicket", "crmOffice", "crmRegion", "crmRoute", "crmBranch", "crmTeam",
  "crmCall", "crmTemplate", "crmDetached"];
function service(runtime = "go") {
  const modules = names.map((name, i) => {
    const relation = i > 0 && i <= 12;
    const survey = name === "crmSurvey";
    const fields = ["label:string!", survey ? "rating:integer!" : "score:integer", "active:boolean",
      "notes:text", "code:string", ...(i >= 16 ? [] : [relation ? "recordId:ref(crmRecord)" : "amount:number"])];
    return { name, domain: "", statuses: "", fields: fields.join(","),
      ...(survey && { options: { rating: { min: 1, max: 5 } } }) };
  });
  return { name: "field-review", runtime, database: "postgres", enterprise: false, modules };
}
function fixture(t, runtime = "go", cohort = "baseline", database = "postgres") {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "kp-plan-"));
  t.after(() => fs.rmSync(stage, { recursive: true, force: true }));
  const owner = service(runtime);
  owner.database = database;
  if (cohort === "index-pair") owner.modules = owner.modules.filter((m) => ["crmRecord", "crmSurvey"].includes(m.name));
  // A second, explicitly synthetic cohort exercises the original review
  // volume. Keep the independent 106-field baseline unchanged.
  if (cohort === "comparison") {
    const detached = owner.modules.find((m) => m.name === "crmDetached");
    detached.fields = detached.fields.replace(",notes:text", "");
    for (const m of owner.modules.slice(0,7))
      m.options = { ...m.options, code:{index:true} };
  }
  const root = path.join(stage, owner.name);
  const [command, ...prefix] = runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
  function run(args, { cwd = root, input, env } = {}) {
    const values = { ...process.env, ...env };
    if (!env?.DATABASE_URL) delete values.DATABASE_URL;
    return execFileSync(command, [...prefix, ...args], { cwd, env: values, encoding: "utf8", input, stdio: "pipe", timeout: 120000 });
  }
  run(["build-service"], { cwd: stage, input: JSON.stringify(owner) });
  return { root, run, owner, cli: [command, ...prefix] };
}
module.exports = { fixture, service };
