// Synthetic services only. Compare local source, private console state,
// receipt files, settings and data without logging their names or contents.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

function tree(base) {
  const hash = createHash("sha256");
  const read = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file, { bigint: true });
      hash.update(path.relative(base, file));
      if (stat.isDirectory()) read(file);
      else {
        hash.update(String(stat.mtimeNs));
        if (stat.isSymbolicLink()) hash.update(fs.readlinkSync(file));
        if (stat.isFile()) hash.update(fs.readFileSync(file));
      }
    }
  };
  read(base);
  return hash.digest("hex");
}

function backupPreview(run, root, env, driver) {
  const base = path.dirname(root);
  const before = tree(base);
  // Creating and deleting a temporary directory would change this timestamp
  // even though the tree looks identical after the command returns.
  const directoryTime = () => fs.statSync(base, { bigint: true }).mtimeNs;
  const time = directoryTime();
  const tools = env.PATH;
  let result;
  try {
    env.PATH = "";
    result = JSON.parse(run("backup", "--dry-run"));
  } catch (error) {
    assert.fail(/unknown option/i.test(String(error.stderr))
      ? "backup does not recognize --dry-run"
      : "backup preview did not succeed");
  } finally {
    env.PATH = tools;
  }
  assert.equal(directoryTime(), time, "backup preview must not stage any files");
  assert.equal(tree(base), before, "backup preview must preserve the project and private storage");
  assert.deepEqual(result, {
    operation: "backup-preview",
    driver,
    revision: 1,
    dryRun: true,
    pending: driver === "sqlite" ? ["sqlite-backup", "verify-copy", "publish-copy"] : ["native-backup", "publish-copy"],
  });
}

function preview(run, root, driver, target, sha256) {
  const base = path.dirname(root);
  const before = tree(base);
  let result;
  try {
    result = JSON.parse(run("restore", target, sha256, "--dry-run"));
  } catch (error) {
    assert.fail(
      /unknown option/i.test(String(error.stderr))
        ? "restore does not recognize --dry-run"
        : "restore preview did not succeed",
    );
  }
  assert.equal(tree(base), before, "the preview must leave the service and private file tree unchanged");
  assert.deepEqual(Object.keys(result).sort(), [
    "driver",
    "dryRun",
    "operation",
    "pending",
    "revision",
    "sha256",
  ]);
  assert.equal(result.dryRun, true);
  assert.equal(result.operation, "restore-preview");
  assert.equal(result.revision, 1);
  assert.equal(result.driver, driver);
  assert.equal(result.sha256, sha256);
  assert.deepEqual(
    result.pending,
    driver === "sqlite" ? ["publish-copy"] : ["create-database", "native-restore", "verify-copy"],
  );
}

async function state(driver, source, db, env) {
  const { connect, details, checkDestination } = require("../../gui/database");
  const hash = createHash("sha256");
  await connect(driver, details(driver, source, "", "node"), env, async (client) => {
    if (driver === "mongodb") {
      const list = await client.listCollections({}, { nameOnly: true }).toArray();
      for (const name of list.map((row) => row.name).sort()) {
        hash.update(name);
        hash.update(JSON.stringify(await client.collection(name).find({}).sort({ _id: 1 }).toArray()));
      }
    } else {
      const data = await client.query(
        "SELECT collection,record,payload FROM kp_documents ORDER BY collection,record",
      );
      hash.update(JSON.stringify(driver === "postgres" ? data.rows : data[0]));
    }
  });
  await connect(driver, details(driver, db.restoreURI, "", "node"), env, (client) =>
    checkDestination(driver, client, db.recovery),
  );
  return hash.digest("hex");
}

module.exports = { backupPreview, preview, state };
