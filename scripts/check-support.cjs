// Support is designated in a reviewed repository record. Never infer it
// from an installed binary, a Git tag, or a passing development test.
const fs = require("node:fs"),
  path = require("node:path");
const assert = require("node:assert/strict");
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
function checkApproval(pair, signed, data) {
  for (const key of ["owner", "contact", "start", "go", "node", "evidence"])
    assert.equal(signed[key], pair[key], "Approval does not match the support pair");
  assert.equal(signed.decision, "approved");
  assert.equal(signed.sha256, require("node:crypto").createHash("sha256").update(data).digest("hex"));
  require("./support-history.cjs").validateDesignation(JSON.parse(data), pair);
}
function review(pairs, asOf, exists = recorded) {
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
    assert.ok(approval !== evidence && exists(approval) && exists(evidence), "Missing approval or evidence");
    if (exists === recorded) {
      const signed = JSON.parse(fs.readFileSync(path.join(root, approval), "utf8"));
      const data = fs.readFileSync(path.join(root, evidence));
      checkApproval(pair, signed, data);
    }
    const begins = date(start),
      year = begins.getUTCFullYear();
    assert.equal(begins.getUTCMonth(), 0);
    const goLine = line(go),
      nodeLine = line(node);
    if (previous) assert.ok(year > previous.year && goLine > previous.goLine && nodeLine > previous.nodeLine);
    previous = { year, goLine, nodeLine };
    const end = new Date(begins);
    end.setUTCFullYear(year + 2);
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
module.exports = { review, checkApproval };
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
