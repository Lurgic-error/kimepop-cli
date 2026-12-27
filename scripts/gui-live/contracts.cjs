// Each test owns a different database. Keep driver diagnostics and child
// environments private, even when an assertion contains a connection URL.
const { db } = require("./env.cjs");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
if (process.env.KP_LIVE_FIXTURE !== "1" || __dirname !== process.cwd()) {
  throw Error("Run with scripts/verify-gui-live.sh");
}
const results = [];
function verify(file, engine, config) {
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "tests/" + file], {
    cwd: process.env.R,
    env: { ...process.env, ...config, KP_EVIDENCE: process.env.E },
    timeout: 270000,
    encoding: "utf8",
  });
  const output = result.stdout || "";
  const total = output.match(/^# tests ([1-9]\d*)$/m)?.[1];
  const passes = output.match(/^# pass (\d+)$/m)?.[1];
  let reason;
  if (result.error?.code === "ETIMEDOUT") reason = "timeout";
  else if (result.error || result.signal) reason = "interrupted";
  else if (result.status !== 0) reason = "failed";
  else if (/^# (skipped|todo) [1-9]/m.test(output)) reason = "skipped";
  else if (!total || passes !== total || !/^# skipped 0$/m.test(output)) reason = "incomplete";
  const summary = { file, engine, passed: !reason };
  if (reason) {
    summary.reason = reason;
    // Return only the known test file and numeric coordinates. Child stacks,
    // assertion messages, request bodies and absolute paths stay private.
    const suffix = output.replaceAll("\\", "/").split("/tests/" + file + ":").slice(1);
    const locations = suffix.map(line => line.match(/^\d+:\d+/)?.[0]).filter(Boolean);
    if (locations.length) summary.location = file + ":" + (locations[1] || locations[0]);
    process.exitCode = 1;
  }
  results.push(summary);
  console.log(summary.location || file, engine, reason || "passed");
}
for (const engine of ["mysql", "postgres"]) {
  for (const name of ["numbering", "number-backfill"]) {
    const fixture = db("node", engine, "kp" + name.replace("-", ""), true);
    verify("integration/" + name + ".test.js", engine, {
      KP_NUMBER_DB: engine,
      ["KP_" + engine.toUpperCase()]: fixture.DATABASE_URL,
      KP_MYSQL_PUBLIC_KEY: fixture.MYSQL_SERVER_PUBLIC_KEY_FILE,
    });
  }
}
for (const name of ["admin", "admin-issuer"]) {
  const fixture = db("node", "mongodb", "kp" + name.replace("-", ""), true);
  verify("browser/" + name + ".cjs", "mongodb", { KP_IAM_TEST_MONGO: "1", MONGO_URI: fixture.MONGO_URI });
}
fs.writeFileSync(path.join(process.env.E, "contracts.json"), JSON.stringify(results, null, 2) + "\n");
