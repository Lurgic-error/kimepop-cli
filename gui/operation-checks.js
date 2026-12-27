// Interactive checks for a trusted, saved project. Never reuse this list as
// a schedule allowlist. Neither the command nor any runner flags come from the client.
const { stripVTControlCharacters } = require("node:util");
const { UserError } = require("../utils/project");
const summarize = require("./operation-tests");
const titles = {
  doctorStrict: "Strict diagnostics",
  verify: "Go verification",
  benchmark: "Go benchmarks",
};

async function strict(tool, cli, settings, go, run) {
  let unfinished,
    missingModules = false;
  const { code } = await tool(cli[0], [...cli.slice(1), "doctor", "--strict"], {
    ...settings,
    allowFailure: true,
    lines(line) {
      const plain = stripVTControlCharacters(line);
      if (!go && /^\s*FAIL\s+§4\.1\s+At least one module exists — no modules under src\/modules$/.test(plain))
        missingModules = true;
      const result = (
        go
          ? /^--strict rejected (\d{1,8}) unfinished authored files$/
          : /^--strict: (\d{1,8}) unfinished item\(s\) count as failures$/
      ).exec(plain);
      if (result) unfinished = Number(result[1]);
    },
  });
  if (!code) {
    run.diagnostics = { unfinished: 0 };
    run.message = "Strict diagnostics passed. No unfinished items were reported.";
    return;
  }
  const local = (go ? "kimepop-go" : "kimepop") + " doctor --strict";
  if (missingModules)
    throw new UserError("No modules found. Add a module, apply the changes and check the saved project again.");
  if (unfinished) run.diagnostics = { unfinished };
  throw new UserError(
    (unfinished
      ? unfinished + (unfinished === 1 ? " unfinished item." : " unfinished items.")
      : "Strict diagnostics failed.") +
      " Run " +
      local +
      " locally to review all findings.",
  );
}

// Retain only the standard Go measurements. Arbitrary package paths, names,
// custom metrics and logs have no place in the console's shared history.
function benchmarkReport() {
  const report = { rows: [], total: 0 };
  const units =
    /^Benchmark\S*\s+([1-9]\d{0,15})\s+(\d+(?:\.\d+)?) ns\/op\s+(?:\d+(?:\.\d+)? MB\/s\s+)?(\d{1,16}) B\/op\s+(\d{1,16}) allocs\/op\s*$/;
  function line(value) {
    if (value.length > 4096) return;
    const match = units.exec(value);
    if (!match) return;
    const [iterations, ns, bytes, allocations] = match.slice(1).map(Number);
    if (![iterations, bytes, allocations].every(Number.isSafeInteger) || !Number.isFinite(ns)) return;
    report.total++;
    if (report.rows.length < 30) report.rows.push({ iterations, ns, bytes, allocations });
  }
  return Object.assign(report, { line });
}

async function benchmark(tool, cli, settings, run) {
  const report = benchmarkReport();
  const { code } = await tool(cli[0], [...cli.slice(1), "benchmark"], {
    ...settings,
    allowFailure: true,
    lines: report.line,
  });
  if (code)
    throw new UserError("Benchmarking failed. Check dependencies and run kimepop-go benchmark locally.");
  if (!report.total)
    throw new UserError(
      "No benchmark reported standard measurements. Add a Go Benchmark function or check its units.",
    );
  run.benchmarks = { total: report.total, rows: report.rows };
  run.message =
    report.total +
    (report.total === 1 ? " measurement." : " measurements.") +
    " Compare results on the same machine.";
}

// Follow kimepop-go verify in order. The CLI preflight loads and resolves
// the project first. Staging lets the console identify exactly where the
// check stopped and reuse the existing sanitized Go test reporter.
async function verify(tool, cli, settings, run, read) {
  const steps = [
    ["Project diagnostics", [...cli, "doctor"]],
    ["Module integrity", ["go", "mod", "verify"]],
    ["Static analysis", ["go", "vet", "./..."]],
    ["Race tests", ["go", "test", "-json", "-race", "-count=1", "./..."]],
    ["Build", ["go", "build", "./..."]],
  ];
  run.checks = steps.map(([name]) => ({ name, status: "Not run" }));
  for (const [i, [name, [command, ...args]]] of steps.entries()) {
    const step = run.checks[i];
    step.status = "Running";
    try {
      settings.signal?.throwIfAborted();
      if (!i) await tool(cli[0], [...cli.slice(1), "verify", "--dry-run"], settings);
      const tests = command === "go" && args[0] === "test";
      const report = tests ? summarize(settings.cwd, true, read().design.modules) : null;
      const { code } = await tool(command, args, { ...settings, allowFailure: true, lines: report?.line });
      if (report) report.save(run, false);
      if (code || run.suiteFailures) throw Error("Check failed");
      step.status = "Passed";
    } catch (e) {
      const unknown = e instanceof UserError && e.message.startsWith("Outcome unknown");
      step.status = unknown ? "Outcome unknown" : settings.signal?.aborted ? "Cancelled" : "Failed";
      if (unknown || settings.signal?.aborted) throw e;
      throw new UserError(
        name + " failed. Check local dependencies and run kimepop-go verify to see the full report.",
      );
    }
  }
  run.message = "All five verification steps passed, including tests with race detection.";
}

async function runCheck(tool, cli, settings, task, go, run, read) {
  if (task === "doctorStrict") return strict(tool, cli, settings, go, run);
  if (!go) throw new UserError("Choose a Go project for this check.");
  const bounded = {
    ...settings,
    limit: 300000,
    env: { ...settings.env, GOPROXY: "off", GOTOOLCHAIN: "local", GOENV: "off", GOFLAGS: "-mod=readonly" },
  };
  if (task === "benchmark") return benchmark(tool, cli, bounded, run);
  if (task === "verify") return verify(tool, cli, bounded, run, read);
  throw new UserError("Unknown task.");
}

module.exports = { titles, runCheck, benchmarkReport };
