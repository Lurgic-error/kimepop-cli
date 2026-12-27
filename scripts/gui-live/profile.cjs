const { db } = require("./env.cjs"),
  c = require("child_process");
const env = db("go", "mysql", "kp" + process.argv[2], true);
const test = c.spawnSync(
  "go",
  [
    "test",
    "-tags",
    "sqlprofiles",
    "./internal/addons/adapters",
    "-run",
    "TestLiveProfile|TestMySQLDeadlockRetry",
    "-count=1",
  ],
  { cwd: process.env.R, env: { ...env, KIMEPOP_PROFILE: "mysql", KIMEPOP_EMPTY_DATABASE: env.DATABASE_URL } },
);
if (test.status !== 0) throw Error("MySQL concurrency regression");
console.log("MySQL concurrent uniqueness passed");
