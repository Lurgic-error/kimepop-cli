// Native database and generated HTTP contracts. Each Go invocation receives
// exactly one fixture identity. Generated API binaries receive the DML principal.
const path = require("node:path");
const { check, run, verifyComparisons } = require("./fixture.cjs");

const root = path.resolve(__dirname, "../..");

function goTest(title, pkg, name, env) {
  const filter = name.split("/").map((component) => "^" + component + "$").join("/");
  const log = run(title, "go", ["test", "-count=1", "-tags=sqlprofiles", "-p=1", "-parallel=1",
    "-race", "-timeout=12m", "-v", "-run", filter, "./internal/" + pkg], {
    cwd: root, env, timeout: 13 * 60 * 1000,
  });
  check(!/^\s*(?:--- (?:FAIL|SKIP):|FAIL\b)/m.test(log) && log.includes("--- PASS: " + name + " ("),
    title + " did not run to completion");
  return log;
}

module.exports = async function verify(engine, setup, dir, env) {
  const fixture = await setup();
  const key = "KIMEPOP_TEST_" + engine.toUpperCase();
  const admin = { ...env, [key]: fixture.owner };
  const name = engine === "oracle" ? "TestLiveOracle" : "TestLiveSQLServer";
  const profile = goTest("Native adapter", "addons/adapters", name, admin);
  const version = profile.match(/(?:Oracle Database|Microsoft SQL Server) \d+(?:\.\d+){1,5}/)?.[0];
  const cases = ["concurrent_unique_field", "large_Unicode_record"];
  if (engine === "oracle") cases.push("managed_cross-pool_lock");
  check(version && cases.every((label) => profile.includes("--- PASS: " + name + "/" + label + " (")),
    "Native provider or adapter case missing");
  console.log("PASS " + name + " · " + version + " · " + cases.join(", "));
  fixture.grant?.();
  if (engine === "oracle") {
    goTest("Oracle runtime rollback", "addons/adapters", "TestLiveOracleRuntime",
      { ...env, KIMEPOP_TEST_ORACLE_RUNTIME: fixture.runtime });
    console.log("PASS TestLiveOracleRuntime · separate schema owner");
  }
  goTest("Runtime principal", "addons/adapters", "TestLiveVendorRuntime", {
    ...env, KIMEPOP_TEST_VENDOR: engine, KIMEPOP_TEST_VENDOR_RUNTIME: fixture.runtime,
  });
  console.log("PASS TestLiveVendorRuntime · no DDL, audited rollback, commit, close, reopen, update, delete");
  // The native adapter already installed the schema. Verify the generated
  // routes with the same DML-only account used by the running application.
  const compare = goTest("Generated HTTP parity", "scaffold", "TestLiveDocumentHTTP/" + engine,
    { ...env, [key]: fixture.runtime });
  verifyComparisons(engine, compare);
  console.log("PASS TestLiveDocumentHTTP/" + engine +
    " · runtime login · strict 104 exact + 10 differences · compatibility 106 exact + 8 historical controls");
  // A fresh project and migration history, independent of comparison records.
  const cli = path.join(dir, "kimepop-go");
  run("Build local generator", "go", ["build", "-o", cli, "./cmd/kimepop-go"], { cwd: root, env });
  const lifecycle = require("./lifecycle.cjs");
  await lifecycle(engine, await setup(), dir, env, cli);
};
