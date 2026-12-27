// Run only on fresh, trusted benchmark-generation output. Like the workspace
// test command this executes generated code. No project scripts are installed.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture, sizes } = require("./benchmark-generation.cjs");
const { runChecks, tool, toolEnvironment } = require("../gui/operation-runtime");

function owners(size, runtime, members) {
  assert.ok(Object.hasOwn(sizes, size) && ["node", "go"].includes(runtime));
  const expected = new Map();
  for (const m of fixture(size, runtime).modules) {
    const name = m.service || "inventory";
    if (!expected.has(name)) expected.set(name, []);
    expected.get(name).push(m.name);
  }
  assert.equal(members.length, expected.size);
  return members.map((s) => {
    assert.ok(expected.has(s.name));
    assert.equal(s.runtime, runtime);
    assert.equal(s.database, "sqlite");
    assert.deepEqual([...s.owns].sort(), expected.get(s.name).sort());
    expected.delete(s.name);
    return s.name;
  });
}
module.exports = { owners };

async function measure(size, runtime, folder, workers = "1") {
  assert.match(workers, /^[123]$/);
  const root = fs.realpathSync(folder);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "services.json"), "utf8"));
  const queue = owners(size, runtime, manifest.services);
  const start = performance.now();
  let failures = 0;
  async function worker() {
    while (queue.length) {
      const owner = queue.shift();
      const service = path.join(root, "services", owner);
      assert.equal(fs.realpathSync(service), service);
      const ctx = { root: service, env: () => process.env };
      const result = { runtime, owner };
      for (const task of ["build", "tests"]) {
        const run = { kind: task };
        const before = performance.now();
        try {
          if (runtime === "node" && task === "tests") {
            // Keep the console timeout unchanged. A full archive run on a
            // busy host may spend more than three minutes in generated Jest.
            const jest = require("node:module")
              .createRequire(path.join(service, "package.json"))
              .resolve("jest/bin/jest");
            const { output } = await tool(
              process.execPath,
              [jest, "--runInBand", "--json", "--silent", "--ci"],
              {
                cwd: service,
                env: toolEnvironment(process.env),
                collect: true,
                limit: 900000,
              },
            );
            const report = require("../gui/operation-tests")(service, false, []);
            report.jest(JSON.parse(output));
            report.save(run);
            assert.ok(run.counts.passed && !run.suiteFailures && !run.counts.failed);
          } else await runChecks(ctx, task, runtime === "go", run, AbortSignal.timeout(600000));
          result[task + "Ms"] = Math.round(performance.now() - before);
          if (task === "tests") Object.assign(result, run.counts);
        } catch {
          result.failedStage = task;
          failures++;
          break;
        }
      }
      console.log(JSON.stringify(result));
      if (result.failedStage) return;
    }
  }
  await Promise.all(Array.from({ length: Number(workers) }, worker));
  console.log(
    JSON.stringify({
      size,
      runtime,
      workers: Number(workers),
      wallMs: Math.round(performance.now() - start),
      failures,
      remaining: queue.length,
    }),
  );
  if (failures || queue.length) process.exitCode = 1;
}
if (require.main === module)
  measure(...process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
