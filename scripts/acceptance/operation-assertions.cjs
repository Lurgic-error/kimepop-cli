// Join the manual effect review to eligible browser workers. A matching
// request proves which file exercised the route, not that every branch ran.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { parseArgs } = require("node:util");
const { inspect, reconcile, writeNew, check } = require("./control-coverage.cjs");
const { read } = require("./control-indirect.cjs");

const header = "route\taction\teffect\ttest\tline\tassertion\tboundary";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const table = (rows) => rows.map((cells) => cells.join("\t")).join("\n") + "\n";
const keyOf = ({ route, action }) => route + "\t" + action;

function review(root, operations, tables, attempts) {
  const declared = new Map(operations.map((op) => [keyOf(op), op.mode]));
  const observed = new Map();
  const passed = new Set();
  for (const attempt of attempts || []) {
    if (!attempt.included) continue;
    passed.add(attempt.test);
    for (const request of attempt.network) {
      if (
        !request.stack.length ||
        !Number.isInteger(request.status) ||
        request.status < 200 ||
        request.status >= 300
      )
        continue;
      const key = keyOf(request);
      if (!observed.has(key)) observed.set(key, new Set());
      observed.get(key).add(attempt.test);
    }
  }

  const sources = new Map();
  const inputs = [["route", "action", "effect", "test", "line", "test SHA-256", "review row SHA-256"]];
  const links = [["route", "action", "cited worker", "editor response"]];
  let confirmed = 0;
  let separate = 0;
  const seen = new Set();
  for (const text of tables) {
    const rows = text.split("\n");
    assert.equal(rows.shift(), header, "Unexpected operation review header");
    assert.equal(rows.pop(), "", "Review must end in a newline");
    for (const row of rows) {
      const cells = row.split("\t");
      assert.ok(
        cells.length === 7 && cells.every((v) => v && v.trim() === v && v !== "—"),
        "Incomplete review",
      );
      const [route, action, effect, file, line] = cells;
      const key = keyOf({ route, action });
      assert.ok(declared.has(key), "Undeclared operation " + key);
      assert.equal(declared.get(key), effect, "Wrong effect for " + key);
      assert.ok(!seen.has(key), "Duplicate operation " + key);
      seen.add(key);
      if (!sources.has(file)) {
        assert.match(file, /^tests\/(?:[\w-]+\/)*[\w-]+\.cjs$/, "Invalid test path");
        const full = path.join(root, file);
        assert.equal(fs.realpathSync(full), full, "Invalid test path");
        const bytes = fs.readFileSync(full);
        sources.set(file, { hash: digest(bytes), lines: bytes.toString("utf8").split("\n") });
      }
      const src = sources.get(file);
      assert.ok(
        /^[1-9]\d*$/.test(line) && src.lines[Number(line) - 1]?.trim(),
        "Invalid assertion line for " + key,
      );
      inputs.push([route, action, effect, file, line, src.hash, digest(row)]);
      if (attempts) {
        const files = observed.get(key);
        const eligible = passed.has(file);
        const same = files?.has(file);
        if (same) confirmed++;
        else if (eligible && files?.size) separate++;
        links.push([
          route,
          action,
          eligible ? "passed" : "unverified",
          same ? "same file" : files?.size ? "other file" : "unverified",
        ]);
      }
    }
  }
  assert.equal(seen.size, declared.size, "Missing declared operations");
  const files = { "inputs.tsv": table(inputs) };
  if (attempts) files["links.tsv"] = table(links);
  return {
    summary: {
      declared: seen.size,
      tests: sources.size,
      confirmed: attempts ? confirmed : null,
      separate: attempts ? separate : null,
      unverified: attempts ? seen.size - confirmed - separate : null,
    },
    files,
  };
}

if (require.main === module) {
  const { values } = parseArgs({
    options: {
      source: { type: "string", default: path.resolve(__dirname, "../..") },
      reviews: {
        type: "string",
        default: path.resolve(__dirname, "../../docs/evidence/seven/control-coverage"),
      },
      trace: { type: "string", multiple: true, default: [] },
      out: { type: "string" },
      check: { type: "string" },
    },
  });
  assert.ok(!(values.out && values.check), "Choose --out or --check");
  const index = inspect(values.source);
  const samples = values.trace.flatMap(read).map(({ worker }) => worker);
  const raw = reconcile(index, samples);
  const tables = ["admin", "actions", "projects", "services"].map((name) =>
    fs.readFileSync(path.join(values.reviews, "operation-" + name + ".tsv"), "utf8"),
  );
  // reconcile validates the build, worker source digest and editor stack.
  const attempts = samples.length
    ? samples.map((s, i) => ({ ...s, included: raw.workers[i].included }))
    : null;
  const result = review(index.root, Array.from(raw.outcomes.keys()), tables, attempts);
  if (values.out) writeNew(values.out, result.files);
  if (values.check) check(values.check, result.files);
  console.log(JSON.stringify(result.summary));
  if (result.summary.unverified) process.exitCode = 1;
}

module.exports = { review };
