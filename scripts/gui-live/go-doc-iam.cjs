// Copy next to env.cjs in a private fixture directory. One database per case.
const { db, cfg } = require("./env.cjs");
const { R, KP_LIVE_FIXTURE } = process.env;
const engine = process.argv[2];
const mfa = process.env.KP_GO_DOC_MFA === "1";
if (
  KP_LIVE_FIXTURE !== "1" ||
  process.cwd() !== __dirname ||
  !/^kpguide[0-9a-f]{8}$/.test(cfg.tag) ||
  !(mfa ? ["postgres", "mysql", "mongodb"] : ["mysql", "mongodb"]).includes(engine)
)
  throw Error("Use the test runner");
const fresh = () => db("go", engine, "kpi" + require("node:crypto").randomBytes(5).toString("hex"), true);
Object.assign(process.env, fresh(), { KP_TEST_GO_DOCUMENT: engine });
delete process.env.KP_TEST_NODE_ACCOUNTS;
if (mfa) {
  if (!cfg.mongoSecret || process.env.KP_TENANT_FIXTURE !== "1") throw Error("Use isolated MFA fixtures.");
  process.env.KP_TEST_GO_MFA_DRIVER = engine;
  if (engine === "mongodb") {
    // Only the fixture setup process creates credentials. The running service
    // uses a short-lived user belonging to this one database.
    require("node:test").before(async () => {
      const { MongoClient } = require("mongoose").mongo;
      const actor = new URL(process.env.DATABASE_URL);
      const name = actor.pathname.slice(1);
      const admin = new MongoClient("mongodb://127.0.0.1:" + cfg.mongo + "/?replicaSet=kpTest", {
        auth: { username: "fixture", password: cfg.mongoSecret },
        authSource: "admin",
      });
      try {
        actor.username = name;
        actor.password = require("node:crypto").randomBytes(26).toString("hex");
        await admin
          .db(name)
          .command({ createUser: name, pwd: actor.password, roles: [{ role: "readWrite", db: name }] });
        process.env.DATABASE_URL = process.env.MONGO_URI = actor.href;
      } finally {
        await admin.close();
      }
    });
  }
  require(R + "/tests/browser/admin-mfa.cjs");
} else {
  // The HTTPS certificate exists only while the passkey fixture is alive.
  const initial = { ...process.env };
  require("node:test").afterEach(() => {
    for (const key of Object.keys(process.env)) if (!Object.hasOwn(initial, key)) delete process.env[key];
    Object.assign(process.env, initial);
  });
  require(R + "/tests/browser/admin-passkeys.cjs");
  require(R + "/scripts/gui-live/iam-designs.cjs");
}
