// Only aggregate counters and known project-relative labels leave this module.
// Runner-controlled package paths, test names and diagnostics stay transient.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { UserError } = require("../utils/project");
const { contracts } = require("../templates/core/service-links/contract");

const counts = () => ({ passed: 0, failed: 0, skipped: 0, todo: 0 });
const testCategories = new Set(
  "safety security api routes validators actions references events entity model hooks policies integration unit smoke".split(
    " ",
  ),
);
const aliases = /^(?:[a-z][a-zA-Z0-9]{0,43}\/)?[a-z][a-zA-Z0-9]{0,43}$/;
function labels(root, go, modules) {
  const names = new Set(
    modules.map((m) => m.name).filter((name) => typeof name === "string" && aliases.test(name)),
  );
  let sequence = 0,
    base;
  if (go) {
    const file = path.join(root, "go.mod");
    const st = fs.lstatSync(file);
    if (st.isFile() && st.size < 262144) base = fs.readFileSync(file, "utf8").match(/^module\s+(\S+)/m)?.[1];
  } else base = fs.realpathSync(root);
  return (raw) => {
    if (go && base) {
      if (raw === base) return "Project root";
      if (raw === base + "/integrations") return "integrations";
      const mod = raw.startsWith(base + "/") && raw.slice(base.length + 1);
      if (
        mod &&
        (mod === "internal/modules" ||
          (mod.startsWith("internal/modules/") && names.has(mod.slice("internal/modules/".length))))
      )
        return mod;
    }
    if (!go && path.isAbsolute(raw)) {
      try {
        const file = fs.realpathSync(raw);
        const relative = path.relative(base, file).split(path.sep).join("/");
        const plain = relative.match(/^src\/([a-z]+)\.test\.js$/);
        const generated = relative.match(
          /^src\/modules\/(.+)\/tests\/(_generated\/)?([A-Za-z0-9]+)\.test\.js$/,
        );
        if (
          fs.lstatSync(file).isFile() &&
          relative.length <= 140 &&
          ((plain && testCategories.has(plain[1])) ||
            (generated &&
              names.has(generated[1]) &&
              (testCategories.has(generated[3]) || generated[3] === generated[1].split("/").pop())))
        )
          return relative;
      } catch {
        /* A removed or inaccessible suite still contributes its counts. */
      }
    }
    return (go ? "Private package " : "Private suite ") + ++sequence;
  };
}

module.exports = function summarize(root, go, modules) {
  const identify = labels(root, go, modules);
  const linkSuite = go ? "integrations" : "integrations/client.test.cjs";
  let bindingTests;
  const groups = new Map(),
    pending = new Set();
  function group(raw) {
    if (!groups.has(raw)) groups.set(raw, { name: identify(raw), ...counts() });
    return groups.get(raw);
  }
  function line(text) {
    let item;
    try {
      item = JSON.parse(text);
    } catch {
      return;
    }
    if (!item || typeof item.Package !== "string") return;
    const key = item.Package;
    if (typeof item.Test !== "string") {
      if (item.Action === "fail") group(key).status = "Failed";
      return;
    }
    const test = key + "\0" + item.Test;
    if (item.Action === "output" && typeof item.Output === "string") {
      // Go has no TODO result. Only an explicit final TODO diagnostic
      // immediately followed by a native skip qualifies. Keep one bit.
      if (/^\s*--- SKIP:/.test(item.Output)) return;
      if (/^\s+[^\n]+\.go:\d+: TODO(?::[^\n]*)?\s*$/.test(item.Output)) pending.add(test);
      else pending.delete(test);
      return;
    }
    if (!["pass", "fail", "skip"].includes(item.Action)) return;
    const todo = pending.delete(test);
    const kind =
      item.Action === "pass" ? "passed" : item.Action === "fail" ? "failed" : todo ? "todo" : "skipped";
    const row = group(key);
    row[kind]++;
    if (row.name === linkSuite && item.Test === "TestIntegrationBindings")
      bindingTests = kind === "passed" ? "Passed" : kind === "failed" ? "Failed" : "Not run";
  }
  function jest(report) {
    const status = new Map([
      ["passed", "passed"],
      ["failed", "failed"],
      ["pending", "skipped"],
      ["skipped", "skipped"],
      ["disabled", "skipped"],
      ["todo", "todo"],
    ]);
    for (const file of report.testResults) {
      if (typeof file.name !== "string" || !Array.isArray(file.assertionResults))
        throw Error("Invalid suite report");
      const row = group(file.name);
      if (file.status === "failed") row.status = "Failed";
      for (const assertion of file.assertionResults) {
        const result = status.get(assertion.status);
        if (!result) throw Error("Unknown assertion status");
        row[result]++;
      }
    }
    // Never present a partial breakdown as a successful release check.
    const total = totals();
    if (
      report.numFailedTestSuites !==
        Array.from(groups.values()).filter((row) => row.status === "Failed" || row.failed).length ||
      report.numTotalTests !== total.passed + total.failed + total.skipped + total.todo ||
      report.numPassedTests !== total.passed ||
      report.numFailedTests !== total.failed ||
      report.numPendingTests !== total.skipped ||
      (report.numTodoTests ?? 0) !== total.todo
    )
      throw Error("Inconsistent Jest totals");
  }
  function nodeLinks(result, code) {
    const row = { name: linkSuite, ...counts() };
    for (const key of Object.keys(counts())) {
      if (!Number.isSafeInteger(result?.[key]) || result[key] < 0) throw Error("Invalid test count");
      row[key] = result[key];
    }
    if (code || row.failed) row.status = "Failed";
    bindingTests = row.status || (row.passed && result.bindingPassed === true ? "Passed" : "Not run");
    groups.set(Symbol("service-links"), row);
  }
  function totals() {
    const out = counts();
    for (const row of groups.values()) for (const key of Object.keys(out)) out[key] += row[key];
    return out;
  }
  function save(run, linked = false) {
    if (linked) run.bindingTests = bindingTests || "Not run";
    run.counts = totals();
    const rows = [...groups.values()];
    for (const row of rows) {
      if (row.failed || row.status === "Failed") row.status = "Failed";
      else if (linked && row.name === linkSuite && run.bindingTests === "Not run") row.status = "Incomplete";
      else
        row.status = row.passed
          ? "Passed"
          : row.todo && row.skipped
            ? "Not run"
            : row.todo
              ? "TODO"
              : row.skipped
                ? "Skipped"
                : "Empty";
    }
    rows.sort(
      (a, b) =>
        Number(b.status === "Failed") - Number(a.status === "Failed") ||
        Number(b.status === "Incomplete") - Number(a.status === "Incomplete") ||
        b.failed - a.failed ||
        b.todo - a.todo ||
        a.name.localeCompare(b.name),
    );
    run.suiteTotal = rows.length;
    const failures = rows.filter((row) => row.status === "Failed");
    run.suiteFailures = failures.length;
    // Operations shares a bounded private file with the last 80 receipts.
    run.suites = rows.slice(0, 100);
    run.failures = failures.slice(0, 20).map((row) => row.name);
  }
  return { line, jest, nodeLinks, save };
};

// Only the fixed, generated contract location can add a native Node test
// invocation. A workspace review verifies that this member still owns its
// declared links. A standalone service can check its local copy independently.
module.exports.hasBindings = function hasBindings(root, go, expected) {
  try {
    const dir = path.join(root, "integrations");
    const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
    const folder = stat(dir);
    if (!folder && !expected?.integrations.length) return false;
    if (!folder?.isDirectory()) throw Error();
    const file = path.join(dir, "contracts.json");
    const manifest = stat(file);
    const suite = stat(path.join(dir, go ? "client_test.go" : "client.test.cjs"));
    if (!manifest && !suite && !expected?.integrations.length) return false;
    if (!manifest?.isFile() || !suite?.isFile()) throw Error();
    if (expected) {
      const options = { goCommands: go };
      const saved = contracts(JSON.parse(fs.readFileSync(file, "utf8")), options);
      if (!isDeepStrictEqual(saved, contracts(expected, options))) throw Error();
    }
    return true;
  } catch {
    throw new UserError("Review the service link contracts and generated tests for this service.");
  }
};
