const { check, run } = require("./fixture.cjs");
const prepare = require("./project.cjs");
const serve = require("./api.cjs");

async function concurrentWrites(first, second) {
  await first(401, "POST", "", { name: "anonymous" }, "anonymous");
  await first(403, "POST", "", { name: "unauthorized" }, "unrelated");
  const seeded = (await first(201, "POST", "", { name: "first", review: "withheld" })).record;
  check(seeded?.ticketId, "Create did not return a stable ticket ID");
  const ref = "/" + encodeURIComponent(seeded.ticketId);
  await second(401, "GET", ref, undefined, "anonymous");
  await second(403, "GET", ref, undefined, "unrelated");
  const limited = (await second(200, "GET", ref, undefined, "editor")).record;
  check(limited?.name === "first" && !Object.hasOwn(limited, "review"), "Restricted field disclosed");
  await second(403, "PATCH", ref, { review: "forbidden" }, "editor");
  await second(200, "PATCH", ref, { name: "updated" }, "editor");
  const read = (await first(200, "GET", ref)).record;
  check(read?.name === "updated" && read.review === "withheld", "Restricted edit changed durable state");

  // Force independent service processes to compete for the same business key.
  const race = await Promise.all([first, second].map((api) => api([201, 409], "POST", "", { name: "shared" })));
  check(race.map((result) => result.status).sort().join() === "201,409", "Unique key race was not atomic");
  await second(409, "POST", "/bulk", { items: [{ name: "must-rollback" }, { name: "shared" }] });
  for (const api of [first, second]) {
    const rows = (await api(200, "GET")).record;
    check(Array.isArray(rows) && rows.map((r) => r.name).sort().join() === "shared,updated",
      "Concurrent or rejected operation left unexpected records");
  }
  const other = race.find((result) => result.status === 201).record;
  check(other?.ticketId && other.ticketId !== seeded.ticketId, "Invalid concurrent write identity");
  const target = "/" + encodeURIComponent(other.ticketId);
  await first(403, "DELETE", target, { reason: "denied" }, "unrelated");
  await second(200, "DELETE", target, { reason: "test completed" });
  await first(404, "GET", target);
  return ref;
}

module.exports = async function lifecycle(engine, fixture, dir, env, cli) {
  const { cwd, first, upgrade } = prepare(engine, dir, env, cli);
  const admin = { ...env, DB_DRIVER: engine, DATABASE_URL: fixture.owner, KIMEPOP_MIGRATION_ACTOR: "fixture-reviewer" };
  const runtime = { HOME: dir, APP_ENV: "test", DB_DRIVER: engine, DATABASE_URL: fixture.runtime };
  const migrate = (cmd, expected) => {
    const text = run("Migration " + cmd, cli, ["migrate", cmd], { cwd, env: admin });
    check(text.includes(expected), "Unexpected migration " + cmd + " result");
  };
  const refused = (cmd, expectFailure) => run("Refusal of " + cmd, cli,
    ["migrate", cmd], { cwd, env: admin, expectFailure });
  const start = (binary, work) => serve(binary, cwd, runtime, work);
  migrate("apply", "apply 000001-initial");
  migrate("apply", "verified");
  migrate("verify", "verified");
  refused("rollback", /earlier source and a separate database snapshot/);
  fixture.grant?.();
  const verified = run("Runtime verification", cli, ["migrate", "verify"], { cwd, env: runtime });
  check(verified.includes("verified"), "Runtime could not verify the installed schema");
  console.log("PASS fresh generated project, tests, migration preview, apply twice, verify, initial rollback refused");

  let ref;
  await start(first, (left) => start(first, async (right) => { ref = await concurrentWrites(left, right); }));
  console.log("PASS authenticated CRUD, anonymous 401, wrong grants 403, private field checks, duplicate race 201/409, bulk rollback");
  const expectTicket = async (api) => {
    const row = (await api(200, "GET", ref)).record;
    check(row?.name === "updated" && row.review === "withheld", "Record not preserved on reopen");
    return row;
  };
  const second = upgrade();
  migrate("status", "pending 000002-label");
  refused("verify", /pending migrations/);
  await start(second);
  migrate("apply", "apply 000002-label");
  migrate("verify", "verified");
  await start(first);
  migrate("rollback-check", "checked 1 records");
  migrate("rollback", "rollback 000002-label");
  await start(second);
  await start(first, expectTicket);
  console.log("PASS authored hook, legacy upgrade, tests, pending and stale guards, empty addition reversed, earlier binary reopened");

  migrate("apply", "apply 000002-label");
  await start(second, async (api) => {
    await expectTicket(api);
    await api(200, "PATCH", ref, { label: "retained" });
  });
  refused("rollback-check", /new fields contain data/);
  refused("rollback", /new fields contain data/);
  migrate("verify", "verified");
  await start(second, async (api) => {
    check((await expectTicket(api)).label === "retained", "Refused rollback changed new field");
  });
  console.log("PASS reapply, populated-field rollback refused, original ticket and new field verified after restart");
};
