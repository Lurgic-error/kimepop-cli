// Support is designated in a reviewed repository record. Never infer it
// from an installed binary, a Git tag, or a passing development test.
const fs = require("node:fs"),
  path = require("node:path");
const assert = require("node:assert/strict");
const { validateDesignation, endExclusive } = require("./support-history.cjs");
const root = path.resolve(__dirname, "..");
function date(value) {
  assert.match(value, /^\d{4}-\d{2}-\d{2}$/);
  const day = new Date(value + "T00:00:00Z");
  assert.equal(day.toISOString().slice(0, 10), value);
  return day;
}
function line(value) {
  assert.match(value, /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/);
  const [a, b] = value.split(".").map(Number);
  return a * 100000 + b;
}
function recorded(file) {
  if (
    typeof file !== "string" ||
    !file.startsWith("docs/") ||
    file.split("/").some((p) => !p || p === "." || p === "..")
  )
    return false;
  const dest = path.resolve(root, file);
  return (
    fs.existsSync(dest) &&
    fs.realpathSync(dest) === dest &&
    dest.startsWith(path.join(root, "docs") + path.sep) &&
    fs.statSync(dest).isFile() &&
    fs.statSync(dest).size > 0
  );
}
function readRecord(file) {
  assert.ok(recorded(file), "Missing approval or evidence");
  return fs.readFileSync(path.join(root, file));
}
function checkApproval(pair, signed, data, predecessors = []) {
  for (const key of ["owner", "contact", "start", "go", "node", "evidence"])
    assert.equal(signed[key], pair[key], "Approval does not match the support pair");
  assert.equal(signed.decision, "approved");
  assert.equal(signed.sha256, require("node:crypto").createHash("sha256").update(data).digest("hex"));
  validateDesignation(JSON.parse(data), pair, predecessors);
}
function schedule(pairs, asOf) {
  const now = date(asOf);
  assert.ok(Array.isArray(pairs));
  let previous;
  return pairs.map((pair) => {
    const { owner, contact, start, go, node, approval, evidence } = pair;
    for (const field of [owner, contact])
      assert.ok(
        typeof field === "string" &&
          field.trim().length > 2 &&
          field.length <= 160 &&
          !/[\x00-\x1F]/.test(field),
      );
    for (const file of [approval, evidence]) assert.ok(typeof file === "string" && file.trim().length > 0);
    assert.notEqual(approval, evidence);
    const begins = date(start),
      year = begins.getUTCFullYear();
    assert.equal(begins.getUTCMonth(), 0);
    const goLine = line(go),
      nodeLine = line(node);
    if (previous) assert.ok(year > previous.year && goLine > previous.goLine && nodeLine > previous.nodeLine);
    previous = { year, goLine, nodeLine };
    const end = endExclusive(start);
    const days = (end - now) / 86400000;
    const status = now < begins ? "pending" : days <= 0 ? "expired" : days <= 180 ? "ending" : "supported";
    return {
      go,
      node,
      owner,
      contact,
      start,
      endExclusive: end.toISOString().slice(0, 10),
      status,
      notice: status === "ending" ? (days <= 90 ? 90 : 180) : null,
      approval,
      evidence,
    };
  });
}
function review(pairs, asOf, read = readRecord) {
  const lines = schedule(pairs, asOf);
  lines.forEach((pair, i) => {
    const signed = JSON.parse(read(pair.approval));
    checkApproval(pair, signed, read(pair.evidence), lines.slice(0, i));
  });
  return lines;
}
module.exports = { schedule, review, checkApproval };
if (require.main === module) {
  const asOf = process.argv[2] || new Date().toISOString().slice(0, 10);
  const lines = review(require("../docs/SUPPORT-LINES.json"), asOf);
  console.log(
    JSON.stringify(
      { asOf, active: lines.filter((r) => ["supported", "ending"].includes(r.status)).length, lines },
      null,
      2,
    ),
  );
}
