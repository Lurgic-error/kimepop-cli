// Trusted local source only. Never accept a URL, package path or command line.
// Stage exactly the project's reviewed bytes without database or host credentials.
const path = require("node:path"),
  os = require("node:os"),
  fs = require("node:fs");
const { UserError } = require("../utils/project");
const { tool, toolEnvironment } = require("./operation-runtime");
const { put } = require("./source-files");
const { checkedSnapshot, generatedModule } = require("./project");
function reject(reason) {
  throw new UserError(reason);
}

// A direct declaration edit can have a fresh workspace revision while the
// test files still contain older cases. Decode the generated literals
// as data only. Never execute source to find out what it would test.
function casesMatch(files, module, node, entries, target) {
  const { name } = module;
  const equal = require("node:util").isDeepStrictEqual;
  const rules = module.behavior.workflowPolicy.rules;
  const current = (generated, typeOf) => {
    if (!equal(rules, generated)) return false;
    const { ruleInputs } = require("./web/rule-library.mjs");
    const used = new Set([...rules.flatMap(ruleInputs), ...entries.flatMap((entry) => Object.keys(entry.facts))]);
    return module.fields.every((f) => !used.has(f.name) || f.type === typeOf(f.name));
  };
  try {
    if (node) {
      const lines = files
        .get("src/modules/" + name + "/tests/_generated/actions.test.js")
        .data.toString()
        .split("\n");
      const read = (key) => {
        const marker = "const " + key + " = JSON.parse(";
        const declarations = lines.filter((line) => line.trimStart().startsWith(marker));
        if (declarations.length !== 1) throw Error();
        const literal = declarations[0].trim().slice(marker.length);
        if (!literal.endsWith(");")) throw Error();
        return JSON.parse(JSON.parse(literal.slice(0, -2)));
      };
      const saved = read("{ types, rules, scenarios }");
      if (!equal(saved.scenarios, entries) || !current(saved.rules, (key) => saved.types[key])) return false;
      const requests = entries.filter((s) => s.requests?.length);
      return target === "unit" || !requests.length || equal(read("requests"), requests);
    }
    const source = files.get("internal/modules/" + name + "/module_gen.go").data.toString();
    const definition = generatedModule(source);
    if (!current(definition?.workflowPolicy?.rules, (key) => definition.fields[key]?.type)) return false;
    const read = (prefix) => {
      const text = files.get("internal/modules/" + name + "/" + prefix + "scenarios_gen_test.go").data.toString();
      const literal = /json\.Unmarshal\(\[\]byte\(("[^\n]+")\),\s*&cases\)/.exec(text);
      return equal(JSON.parse(JSON.parse(literal[1])), entries);
    };
    return (
      (target === "http" || read("")) &&
      (target === "unit" || !entries.some((s) => s.requests?.length) || read("http_"))
    );
  } catch {
    return false;
  }
}

// Capture only a bounded sequence of categorical results. Each step is
// indexed by its saved comparison position. Never forward worker text,
// operand names, values or actor details into either display or export.
function collectTrace(traces, line, expectedID) {
  if (traces.has(null)) return;
  const record =
    /^kp-rule ([A-Za-z][A-Za-z0-9_-]{0,62}) ([a-z]+(?::(?:true|false|[1-9][0-9]?))?) \.([TFUS]{0,500})$/.exec(
      line,
    );
  if (!record || traces.size >= 32 || (expectedID && record[1] !== expectedID) || traces.has(record[1])) {
    traces.set(null, null);
    return;
  }
  traces.set(record[1], { path: record[2], code: record[3] });
}

function attachTraces(traces, cases, module, entries) {
  function size(c) {
    if (c.not) return size(c.not);
    const group = c.all || c.any;
    return group ? group.reduce((total, child) => total + size(child), 0) : 1;
  }
  const steps = { T: "true", F: "false", U: "unknown", S: "skipped" };
  for (const [id, record] of traces) {
    const check = cases.get("TestBusinessScenarios/" + id);
    const entry = entries.find((s) => s.id === id);
    const rule = module.behavior.workflowPolicy.rules.find((r) => r.id === entry?.rule);
    if (!record || !check || !entry || !rule || check.result === "skip") return false;
    const { path, code } = record;
    const total = size(rule.condition);
    if (
      !total ||
      total > 500 ||
      code.length > total ||
      (path === "inactive" ? code.length !== 0 : !code.length || (!rule.match && code.length !== total))
    )
      return false;
    let outcome = "deny";
    if (path !== "unknown" && path !== "inactive") {
      if (rule.match) {
        if (path.startsWith("case:")) {
          outcome = rule.outcomes[Number(path.slice(5)) - 1];
          if (!["allow", "deny"].includes(outcome)) return false;
        } else if (path !== "unmatched" && path !== "ambiguous") return false;
      } else if (path === "condition:true") outcome = "allow";
      else if (path !== "condition:false") return false;
    }
    if (
      check.result === "pass" &&
      (outcome !== entry.expected || (entry.expectedPath && path !== entry.expectedPath))
    )
      return false;
    check.trace = { outcome, path, steps: [...code.padEnd(total, "S")].map((step) => steps[step]) };
  }
  return true;
}

// Never include worker output, test descriptions, stack traces or facts in
// reports. Observations must follow the saved sequence, including on failure.
function observations(check, entry, receipt) {
  const planned = [{ command: "create", code: 201 }, ...entry.requests];
  if (!Array.isArray(receipt?.calls) || receipt.calls.length > planned.length) return false;
  let total = 0;
  check.calls = [];
  for (const [index, { command, code }] of planned.entries()) {
    const call = receipt.calls[index];
    if (!call) break;
    if (call.operation !== command || !Number.isInteger(call.status) || call.status < 100 || call.status > 599)
      return false;
    check.calls.push({ operation: command, status: call.status });
    total++;
    if (call.status !== code) {
      check.mismatch = { command, expected: code, observed: call.status };
      break;
    }
    total += 2 + Number(code === 200); // response, identity or stored state, successful transition
  }
  if (
    check.calls.length !== receipt.calls.length ||
    !Number.isInteger(receipt.assertions) ||
    receipt.assertions < check.calls.length ||
    receipt.assertions > total
  )
    return false;
  check.assertions = receipt.assertions;
  return (
    check.result !== "pass" ||
    (!check.mismatch && check.calls.length === planned.length && receipt.assertions === total)
  );
}

async function nodeTests(root, cwd, name, target, pattern, entries, cases, traces, signal) {
  const missing = "Install the service test dependencies and regenerate its saved scenarios.";
  const incomplete =
    "The generated Node.js tests did not complete. Check the service and regenerate its saved scenarios.";
  const local = require("node:module").createRequire(path.join(root, "package.json"));
  const test = "src/modules/" + name + "/tests/_generated/actions.test.js";
  if (!fs.existsSync(path.join(cwd, test))) reject(missing);
  let jest;
  try {
    jest = local.resolve("jest/bin/jest");
    if (target !== "unit" && entries.some((s) => s.requests?.length)) {
      local.resolve("better-sqlite3");
      if (!fs.existsSync(path.join(cwd, path.dirname(test), "httpReplay.js"))) reject(missing);
    }
  } catch {
    reject(missing);
  }
  const env = toolEnvironment(process.env);
  const { code, output } = await tool(
    process.execPath,
    [
      jest,
      "--runInBand",
      "--json",
      "--silent",
      "--no-cache",
      "--ci",
      "--config",
      JSON.stringify({ rootDir: cwd, testEnvironment: "node" }),
      "--testNamePattern",
      "^" + pattern + " scenarios ",
      "--runTestsByPath",
      test,
    ],
    {
      cwd,
      signal,
      limit: 240000,
      allowFailure: true,
      collect: true,
      env: {
        ...env,
        KIMEPOP_CAPTURE_SCENARIOS: "1",
        TMPDIR: cwd,
        TMP: cwd,
        TEMP: cwd,
        NODE_PATH: [path.join(root, "node_modules"), env.NODE_PATH].filter(Boolean).join(path.delimiter),
      },
    },
  );
  const lines = output.trimEnd().split("\n");
  let results;
  const receipts = new Map();
  try {
    const suites = JSON.parse(lines.pop()).testResults;
    if (suites.length !== 1 || !Array.isArray(suites[0].assertionResults)) reject(incomplete);
    results = suites[0].assertionResults;
    for (const line of lines)
      if (line.startsWith("kp-rule ")) collectTrace(traces,line);
      else if (line.startsWith("kp-http ")) {
        const receipt = JSON.parse(line.slice(8));
        if (!receipt || receipts.has(receipt.id)) reject(incomplete);
        receipts.set(receipt.id, receipt);
      }
  } catch {
    reject(incomplete);
  }
  for (const check of cases.values()) {
    const entry = entries.find((s) => s.id === check.id);
    const title =
      check.kind === "unit"
        ? "Business scenarios " + entry.id + " · " + entry.rule + " should " + entry.expected
        : "HTTP scenarios " + entry.id + " · HTTP";
    const found = results.filter((s) => s?.fullName === title);
    if (found.length !== 1 || !["passed", "failed"].includes(found[0].status)) reject(incomplete);
    const result = found[0];
    check.result = result.status === "passed" ? "pass" : "fail";
    check.durationMs = Number.isFinite(result.duration) ? Math.max(0, Math.round(result.duration)) : 0;
    if (check.kind === "http") {
      if (!observations(check, entry, receipts.get(check.id))) reject(incomplete);
      receipts.delete(check.id);
    } else if (check.result === "pass") check.assertions = entry.expectedPath ? 2 : 1;
  }
  if (receipts.size || (code !== 0 && ![...cases.values()].some((s) => s.result === "fail"))) reject(incomplete);
  return { code };
}
module.exports = async function run(root, workspace, data, signal) {
  const { revision, module: name, target } = data;
  if (
    workspace.deployment ||
    workspace.isWorkspace ||
    Object.keys(data).sort().join() !== "module,revision,target" ||
    !["all", "unit", "http"].includes(target) ||
    typeof name !== "string" ||
    !/^[a-zA-Z][a-zA-Z0-9]{0,62}$/.test(name)
  )
    reject("Select a generated module in its main service.");
  const before = workspace.read();
  const node = before.design.runtime === "node";
  if (before.revision !== revision || (!node && before.design.runtime !== "go"))
    reject("Reopen the current service and review the source.");
  const selected = before.design.modules.find((m) => m.name === name);
  const entries = selected?.behavior?.scenarios;
  if (!entries?.length) reject("Save scenarios in this service before running them.");
  const folder = "internal/modules/" + name;
  const { files } = checkedSnapshot(root, revision);
  const cases = new Map(), traces = new Map();
  for (const entry of entries) {
    if (target !== "http")
      cases.set("TestBusinessScenarios/" + entry.id, { kind: "unit", id: entry.id, rule: entry.rule });
    if (target !== "unit" && entry.requests?.length)
      cases.set("TestHTTPScenarios/" + entry.id, { kind: "http", id: entry.id, rule: entry.rule });
  }
  if (!cases.size) reject("Add HTTP requests to a saved scenario first.");
  if (!casesMatch(files, selected, node, entries, target))
    reject("Regenerate the current scenarios and reopen this service.");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-scenarios-"));
  try {
    for (const [rel, entry] of files) put(cwd, rel, entry);
    const pattern = { all: "(Business|HTTP)", unit: "Business", http: "HTTP" }[target];
    const start = performance.now();
    const { code } = node
      ? await nodeTests(root, cwd, name, target, pattern, entries, cases, traces, signal)
      : await tool(
          "go",
          ["test", "-mod=readonly", "-count=1", "-json", "-run", "^Test" + pattern + "Scenarios$", "./" + folder],
          {
            cwd,
            env: { ...toolEnvironment(process.env), GOTOOLCHAIN: "local", GOPROXY: "off", GOENV: "off",
              KIMEPOP_CAPTURE_SCENARIOS: "1" },
            limit: 240000,
            signal,
            allowFailure: true,
            lines: (line) => {
              let event;
              try {
                event = JSON.parse(line);
              } catch {
                return;
              }
              const c = cases.get(event.Test);
              if (!c || !event.Package?.endsWith("/" + folder)) return;
              if (["pass", "fail", "skip"].includes(event.Action)) {
                c.result = event.Action;
                if (c.kind === "unit" && event.Action === "pass")
                  c.assertions = entries.find((s) => s.id === c.id).expectedPath ? 2 : 1;
                c.durationMs = Math.round(event.Elapsed * 1000) || 0;
              }
              if (event.Action === "output" && c.kind === "unit") {
                const record = /\bkp-rule [^\r\n]*/.exec(event.Output);
                if (record) collectTrace(traces,record[0],c.id);
              }
              if (event.Action === "output" && c.kind === "http") {
                const check =
                  /scenario-check (response|identity|transition|stored|request ([a-zA-Z0-9]+) (\d{3}))\s*$/.exec(
                    event.Output,
                  );
                if (check) {
                  const entry = entries.find((s) => s.id === c.id);
                  if (check[2]) {
                    const commands = ["create", ...entry.requests.map((s) => s.command)];
                    const calls = (c.calls ??= []);
                    if (commands[calls.length] !== check[2]) return;
                    calls.push({ operation: check[2], status: Number(check[3]) });
                  }
                  c.assertions = (c.assertions || 0) + 1;
                }
                const m = /\b([a-zA-Z0-9]+) expected HTTP (\d{3}), observed (\d{3})\s*$/.exec(event.Output);
                if (m && entries.some((s) => s.id === c.id && s.requests.some((r) => r.command === m[1])))
                  c.mismatch = { command: m[1], expected: +m[2], observed: +m[3] };
              }
            },
          },
        );
    workspace.assertSelection();
    if (workspace.read().revision !== revision)
      reject("Source changed during the run. Refresh before checking results.");
    const checks = [...cases.values()];
    if (checks.some((c) => !c.result) || (code !== 0 && !checks.some((c) => c.result === "fail")))
      reject("The test suite did not complete. Verify the local Go dependencies and regenerate the saved tests.");
    if (!attachTraces(traces,cases,selected,entries))
      reject("The generated traces do not match the saved rules. Regenerate the tests before running them again.");
    return { module: name, revision, target, durationMs: Math.round(performance.now() - start), checks };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
};
