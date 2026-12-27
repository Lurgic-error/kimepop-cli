// Use only local disposable database services created by env.cjs.
const { db, cfg } = require("./env.cjs");
const { R, KP_LIVE_FIXTURE } = process.env;
if (KP_LIVE_FIXTURE !== "1" || process.cwd() !== __dirname || !/^kpguide[0-9a-f]{8}$/.test(cfg.tag))
  throw Error("Use the test runner");
const fixture = require(R + "/tests/operations-record-files.cjs");
const runtime = process.argv[2] || "go";
if (!["go", "node"].includes(runtime)) throw Error("Choose go or node.");
for (const engine of ["mysql", "mongodb", "postgres"])
  fixture(
    engine,
    db(runtime, engine, "kpf" + require("node:crypto").randomBytes(5).toString("hex"), true),
    runtime,
  );
