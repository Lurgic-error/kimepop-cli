// Private entry for the verified Go launcher. No project JS, service .env,
// console state, app code or destination connection is loaded here.
const fs = require("node:fs");
const path = require("node:path");
const { UserError } = require("../utils/project");
const network = require("./backupNetwork");

async function request() {
  const data = Buffer.alloc(2048);
  let length = 0;
  for await (const piece of process.stdin) {
    if (length + piece.length > data.length) throw Error();
    length += piece.copy(data, length);
  }
  const job = JSON.parse(data.toString("utf8", 0, length));
  const { driver, name, revision, target, approved, dryRun } = job;
  if (
    Object.keys(job).some(
      (k) => !["driver", "name", "revision", "target", "approved", "dryRun"].includes(k),
    ) ||
    !["mysql", "mongodb"].includes(driver) ||
    typeof dryRun !== "boolean" ||
    typeof name !== "string" ||
    !name ||
    typeof revision !== "string" ||
    !/^[0-9a-f]{64}$/.test(revision) ||
    (target === undefined
      ? approved !== undefined
      : typeof target !== "string" || typeof approved !== "string" || !/^[0-9a-f]{64}$/.test(approved))
  )
    throw Error();
  const root = fs.realpathSync(process.cwd());
  const file = path.join(root, "kimepop.json");
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1 << 20) throw Error();
  const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
  if (pkg.enterprise || pkg.name !== name || pkg.database !== driver || !process.env.KIMEPOP_BACKUP_PATH)
    throw new UserError("Check the saved service name, database profile and backup path.");
  return {
    project: { root },
    pkg,
    env: process.env,
    runtime: "go",
    driver,
    revision,
    dryRun,
    backup: path.resolve(process.env.KIMEPOP_BACKUP_PATH),
    target,
    approved,
  };
}

async function run() {
  try {
    const receipt = await network(await request());
    return { receipt };
  } catch (error) {
    // Never forward driver, file or child-process diagnostics to the console.
    return {
      message:
        error instanceof UserError
          ? error.message
          : "Cannot verify this copy. Check the service revisions, selected database and private storage.",
    };
  }
}

if (require.main === module) run().then((reply) => process.stdout.write(JSON.stringify(reply)));
