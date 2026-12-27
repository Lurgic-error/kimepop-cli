const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  { execFileSync } = require("node:child_process");
test("support window is derived from the approved date and requires both runtime attestations", () => {
  const { review } = require("../scripts/check-support.cjs");
  const pair = {
    start: "2027-01-15",
    owner: "release team",
    contact: "service desk",
    approval: "approvals/annual",
    evidence: "evidence/checks",
    go: "0.5",
    node: "3.4",
  };
  const verified = (p) => ["approvals/annual", "evidence/checks"].includes(p);
  const at = (day) => review([pair], day, verified)[0];
  assert.equal(at("2027-01-14").status, "pending");
  assert.equal(at("2027-01-15").status, "supported");
  assert.equal(at("2028-10-20").status, "ending");
  assert.equal(at("2029-01-15").status, "expired");
  for (const bad of [
    { owner: "" },
    { start: "2027-01-32" },
    { start: "2027-07-01" },
    { go: "0.5.0-dev" },
    { node: undefined },
    { approval: "pending" },
    { evidence: "missing" },
  ])
    assert.throws(() => review([{ ...pair, ...bad }], "2027-12-15", verified));
  assert.throws(() => review([pair, pair], "2027-12-15", verified));
  assert.throws(() =>
    review([pair, { ...pair, start: "2028-01-15", go: "0.4", node: "3.5" }], "2027-12-15", verified),
  );
});
for (const [tag, commit] of [
  ["v3.3.1", "ad322cd9de6baf5e1b21e4e832930d92f978d6ca"],
  ["v3.3.2", "91fb4550597f4ad1ff930ab6c844dddbf7341688"],
]) {
  test(
    tag + " authored policy survives upgrade and regeneration",
    { skip: process.env.KP_HISTORY !== "1" },
    (t) => {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-history-"));
      t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
      const git = (...args) =>
        execFileSync("git", args, {
          cwd: path.resolve(__dirname, ".."),
          stdio: "pipe",
          maxBuffer: 32 * 1024 * 1024,
        });
      assert.equal(
        git("rev-parse", tag + "^{commit}")
          .toString()
          .trim(),
        commit,
      );
      execFileSync("tar", ["-xf", "-", "-C", temp], {
        input: git("archive", commit),
        stdio: ["pipe", "pipe", "pipe"],
      });
      const old = path.join(temp, "bin/cli.js"),
        current = require.resolve("../bin/cli"),
        app = path.join(temp, "ledger");
      const cli = (dir, tool, ...args) =>
        execFileSync(process.execPath, [tool, ...args], {
          cwd: dir,
          stdio: "pipe",
          maxBuffer: 32 * 1024 * 1024,
        });
      cli(temp, old, "new", "ledger");
      cli(app, old, "m", "claim", "-f", "title:string!,quantity:integer!");
      const policy = path.join(app, "src/modules/claim/policies/claim.policy.js");
      fs.appendFileSync(policy, "\n// preserved team policy\n");
      const before = fs.readFileSync(policy);
      cli(app, current, "upgrade", "--dry-run", "--allow-dirty");
      assert.deepEqual(fs.readFileSync(policy), before);
      cli(app, current, "upgrade", "--allow-dirty");
      cli(app, current, "generate");
      cli(app, current, "doctor");
      assert.deepEqual(fs.readFileSync(policy), before);
    },
  );
}
