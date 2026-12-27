const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-account-upgrade-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "issuer");
  const run = (...args) =>
    execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
      cwd: fs.existsSync(root) ? root : dir,
      stdio: "pipe",
      encoding: "utf8",
    });
  run("new", "issuer");
  run("add-iam");
  const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
  const write = (name, value) => fs.writeFileSync(path.join(root, name), value);
  return { root, run, read, write };
}
test("Node add-iam installs transaction-backed account policy and permits a reviewed upgrade only on pristine sources", (t) => {
  const { root, run, read, write } = fixture(t);
  const pkg = JSON.parse(read("package.json"));
  assert.ok(pkg.dependencies["@simplewebauthn/server"] && pkg.dependencies.otpauth);
  run("doctor");
  const file = "src/modules/auth/account-policy/config.js";
  const original = read(file);
  run("generate");
  assert.equal(read(file), original);
  const marker = "src/modules/auth/README.md";
  write(marker, "authored\n");
  const guard = "src/middleware/authenticate.js";
  const oldSource = read(guard)
    .replace(/\/\/ Session checks belong[\s\S]*?(?=function authenticate\()/, "")
    .replace(/  if \(external\) \{[\s\S]*?(?=  try \{\n    const claims = verifyAccessToken)/, "")
    .replace(/    if \(tenantScope [\s\S]*?(?=    req.user = toUser\(claims\);)/, "");
  fs.rmSync(path.join(root, "src/modules/auth/account-policy"), { recursive: true });
  delete pkg.dependencies.otpauth;
  delete pkg.dependencies["@simplewebauthn/server"];
  write("package.json", JSON.stringify(pkg));
  write(guard, oldSource + "\n// authored\n");
  assert.throws(() => run("upgrade-iam"), /authenticate.js/);
  assert.equal(read(guard), oldSource + "\n// authored\n");
  assert.ok(!fs.existsSync(path.join(root, file)));
  write(guard, oldSource);
  assert.match(run("upgrade-iam", "--dry-run"), /account-policy/);
  assert.ok(!fs.existsSync(path.join(root, file)));
  run("upgrade-iam");
  assert.equal(read(file), original);
  assert.equal(read(marker), "authored\n");
  assert.match(read(guard), /principal\(claims\)/);
  assert.ok(JSON.parse(read("package.json")).dependencies.otpauth);
  run("doctor");
  run("upgrade-iam");
  assert.equal(read(file), original);
  write(file, original + "\n// user change");
  assert.throws(() => run("upgrade-iam"), /config.js/);
  assert.equal(read(file), original + "\n// user change");
});

test("legacy Node consumers can review session binding on both MongoDB and SQLite without installing local IAM", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-legacy-consumer-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const db of ["mongodb", "sqlite"]) {
    const name = "app-" + db,
      root = path.join(dir, name);
    const run = (...args) =>
      execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
        cwd: fs.existsSync(root) ? root : dir,
        stdio: "pipe",
        encoding: "utf8",
      });
    run("new", name, "--db", db);
    const guard = path.join(root, "src/middleware/authenticate.js");
    const helper = path.join(root, "src/core/iam/sessionIssuer.js");
    const pkg = path.join(root, "package.json");
    const previous = fs.readFileSync(pkg, "utf8");
    const expected = fs.readFileSync(guard, "utf8");
    const legacy = expected
      .replace(/\/\/ Session checks belong[\s\S]*?(?=function authenticate\()/, "")
      .replace(/  if \(external\) \{[\s\S]*?(?=  try \{\n    const claims = verifyAccessToken)/, "")
      .replace(/    if \(tenantScope [\s\S]*?(?=    req.user = toUser\(claims\);)/, "");
    const currentVerifier = fs.readFileSync(helper, "utf8");
    // Freeze the generated verifier so template edits cannot silently change
    // which historical versions the upgrade is expected to recognize.
    const boundVerifier = fs.readFileSync(path.join(__dirname, "fixtures/iam/sessionIssuer.js.txt"), "utf8");
    const previousVerifier = boundVerifier.replace(
      '  if (socketPath) {\n    if (env.KIMEPOP_IAM_ORIGIN || !path.isAbsolute(socketPath)) throw fail();',
      '  if (socketPath && path.isAbsolute(socketPath) && !env.KIMEPOP_IAM_ORIGIN) {',
    );
    fs.writeFileSync(helper, previousVerifier + "// operator change\n");
    assert.throws(() => run("upgrade-iam"), /sessionIssuer/);
    fs.writeFileSync(helper, previousVerifier);
    assert.match(run("upgrade-iam", "--dry-run"), /sessionIssuer/);
    assert.equal(fs.readFileSync(helper, "utf8"), previousVerifier);
    run("upgrade-iam");
    assert.equal(fs.readFileSync(helper, "utf8"), currentVerifier);
    fs.writeFileSync(helper, boundVerifier + "// operator change\n");
    assert.throws(() => run("upgrade-iam"), /sessionIssuer/);
    assert.equal(fs.readFileSync(helper, "utf8"), boundVerifier + "// operator change\n");
    fs.writeFileSync(helper, boundVerifier);
    run("upgrade-iam");
    assert.equal(fs.readFileSync(helper, "utf8"), currentVerifier);
    fs.unlinkSync(helper);
    fs.writeFileSync(guard, legacy);
    assert.match(run("upgrade-iam", "--dry-run"), /sessionIssuer/);
    assert.equal(fs.readFileSync(guard, "utf8"), legacy);
    assert.ok(!fs.existsSync(helper));
    run("upgrade-iam");
    assert.equal(fs.readFileSync(guard, "utf8"), expected);
    assert.ok(fs.existsSync(helper));
    assert.equal(fs.readFileSync(pkg, "utf8"), previous);
    assert.ok(!fs.existsSync(path.join(root, "src/modules/auth")));
    assert.match(run("upgrade-iam", "--dry-run"), /changes 0/);
  }
});

test("SQL IAM installation preserves custom modules and accepts only the previous guarded database initializer", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-sql-install-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "issuer");
  const run = (...args) =>
    execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
      cwd: fs.existsSync(root) ? root : dir,
      encoding: "utf8",
      stdio: "pipe",
    });
  run("new", "issuer", "--db", "sqlite");
  const file = (name) => path.join(root, name);
  const read = (name) => fs.readFileSync(file(name), "utf8");
  const header = read("src/db.js");
  const legacy = header
    .replace(/\/\/ Keep schema verification[\s\S]*?(?=module.exports)/, "")
    .replace("connectDatabase: initializeService", "connectDatabase");
  const packageOriginal = read("package.json");
  fs.writeFileSync(file("src/db.js"), legacy + "\n// customer hook");
  assert.throws(() => run("add-iam"), /customized src\/db.js/);
  assert.equal(read("src/db.js"), legacy + "\n// customer hook");
  assert.equal(read("package.json"), packageOriginal);
  fs.writeFileSync(file("src/db.js"), legacy);
  fs.mkdirSync(file("src/modules/auth"));
  fs.writeFileSync(file("src/modules/auth/index.js"), "// external authentication");
  assert.throws(() => run("add-iam"), /already installed|reserved/);
  assert.ok(!fs.existsSync(file("src/modules/users")));
  assert.equal(read("src/modules/auth/index.js"), "// external authentication");
  fs.rmSync(file("src/modules/auth"), { recursive: true });
  run("add-iam", "--dry-run");
  assert.equal(read("src/db.js"), legacy);
  assert.equal(read("package.json"), packageOriginal);
  run("add-iam");
  assert.equal(JSON.parse(read("package.json")).kimepop.iam, "local");
  assert.equal(read("src/db.js"), header);
  const custom = "src/modules/auth/README.md";
  fs.writeFileSync(file(custom), "my instructions");
  run("generate");
  run("doctor");
  assert.equal(read(custom), "my instructions");
  assert.match(run("upgrade-iam", "--dry-run"), /Planned IAM changes 0/);
});
