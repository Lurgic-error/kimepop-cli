// Offline audit of the named results behind the 30 original feature groups.
// Only preselected titles and digests are exposed. Never emit raw log lines.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const index = path.join(__dirname, "../../docs/evidence/seven/history/behavior-results.tsv");
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const columns = "features\tname\torder\tfailed\tline\tsha256\tpassed\tline\tsha256";

function proof(file, line, digest) {
  assert.ok(
    (/^(completion|seven|repo|tmp|local)\//.test(file) ||
      /^early\/(?:schema\/operations\/.+|numbers-tests\.txt)$/.test(file)) &&
      !file.includes("\\") &&
      file.split("/").every((p) => p && p !== ".." && p !== "."),
    "Use a relative evidence path.",
  );
  assert.match(line, /^[1-9]\d{0,7}$/);
  assert.match(digest, /^[a-f0-9]{64}$/);
  return { file, line: Number(line), digest };
}
function readHistory(text) {
  const [head, ...rows] = text.trimEnd().split("\n");
  assert.equal(head, columns);
  const seen = new Set();
  assert.ok(rows.length);
  return rows.map((row) => {
    const values = row.split("\t");
    assert.equal(values.length, 9);
    const [ids, name, order, f, line, fd, p, pass, pd] = values;
    assert.ok(
      name && name.trim() === name && !seen.has(name),
      "A behavior needs a single named result pair.",
    );
    seen.add(name);
    const features = ids.split(",").map(Number);
    assert.ok(
      features.every((n, i) => Number.isInteger(n) && n >= 1 && n <= 30 && (!i || n > features[i - 1])),
    );
    assert.ok(["recorded", "retrospective", "reconciliation"].includes(order));
    assert.notEqual(fd, pd, "The original and passing runs must be separate.");
    return { features, name, order, failed: proof(f, line, fd), passed: proof(p, pass, pd) };
  });
}
function parseResult(line) {
  const text = line.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "").trim();
  const marker =
    /^(?:# )?(✗|✕|✖|×|not ok|✘|✓|✔|ok|FAIL|PASS)\s+(?:\d+ - )?(.+?)(?:\s+\(\d+(?:\.\d+)?(?:ms|s)\))?$/.exec(
      text,
    );
  if (!marker) return null;
  return { title: marker[2], status: ["✓", "✔", "ok", "PASS"].includes(marker[1]) ? "passed" : "failed" };
}
function verifyLine(bytes, title, status, result) {
  assert.ok(["failed", "passed"].includes(status));
  assert.equal(sha256(bytes), result.digest, "The evidence file changed.");
  const line = bytes.toString("utf8").split(/\r?\n/)[result.line - 1];
  assert.ok(line, "Missing evidence line.");
  const marker = parseResult(line);
  assert.ok(marker && marker.title === title, "The exact test title is missing.");
  assert.equal(marker.status, status, "Unexpected test outcome.");
  return true;
}

function verifySources(items, roots) {
  function read(file) {
    const [scope, ...parts] = file.split("/");
    assert.ok(roots[scope], "Missing the " + scope + " evidence directory.");
    const root = fs.realpathSync(roots[scope]);
    const target = path.join(root, ...parts);
    assert.ok(fs.realpathSync(target) === target && target.startsWith(root + path.sep));
    assert.ok(fs.statSync(target).isFile() && fs.statSync(target).size <= 36 << 20);
    return fs.readFileSync(target);
  }
  const ledger = JSON.parse(read("completion/feature-checks.json")).features;
  const repeat = read("completion/platform/combined-checks/live25/cascade/reconciliation.tsv")
    .toString("utf8")
    .split(/\r?\n/);
  for (const item of items) {
    assert.deepEqual(
      ledger.filter((f) => f.cases.some((c) => c.name === item.name)).map((f) => f.id),
      item.features,
    );
    for (const status of ["failed", "passed"])
      verifyLine(read(item[status].file), item.name, status, item[status]);
    if (item.order === "reconciliation")
      assert.ok(
        repeat.some((row) => {
          const [, name, initial, , result] = row.split("\t");
          return item.name === name && initial === "Failed" && result === "Passed";
        }),
      );
  }
}
if (require.main === module) {
  const items = readHistory(fs.readFileSync(index, "utf8"));
  const args = process.argv.slice(2);
  if (args.length === 0)
    console.log("Index only. Supply the five run roots and the early design evidence folder for verification.");
  else {
    assert.ok(
      [5, 6].includes(args.length),
      "Supply completion, temporary, 25 December, 26 December survey and repository evidence roots, then the early run root if separate.",
    );
    const [completion, tmp, local, seven, repo, early = path.dirname(path.resolve(completion))] = args;
    verifySources(items, { completion, tmp, local, seven, repo, early });
    console.log(items.length * 2, "recorded results matched a SHA-256 digest, exact title, status and line.");
  }
  console.log(
    items.length,
    "paired titles across",
    new Set(items.flatMap((t) => t.features)).size,
    "feature groups.",
  );
}
module.exports = { readHistory, parseResult, verifyLine, verifySources };
