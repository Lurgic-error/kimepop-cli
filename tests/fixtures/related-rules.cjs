const { service } = require("./workflow-service.cjs");

// Accept a driver name only. A run never connects to an existing database.
module.exports = async function relatedService(t, runtime, configure, options) {
  const driver = process.env.KP_RELATED_DB || "sqlite";
  if (driver === "sqlite") return service(t, runtime, configure, undefined, options);
  const cleanup = [];
  t.after(async () => {
    let failure;
    for (const stop of cleanup.reverse()) {
      try {
        await stop();
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  });
  const local = { after: (fn) => cleanup.push(fn), diagnostic: (text) => t.diagnostic(text) };
  let db;
  if (driver === "postgres") {
    db = await require("./private-postgres.cjs")(local);
    await db.sql("CREATE DATABASE kp_workflow");
    t.diagnostic(db.version);
  } else {
    db = await require("./workflow-database.cjs")(local, driver, runtime);
  }
  return service(local, runtime, configure, db, options);
};
