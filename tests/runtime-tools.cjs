const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { generateKeyPairSync, sign } = require("node:crypto");
function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-tools-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
for (const driver of ["sqlite", "postgres"])
  test(
    driver + " scheduled workers recover leases and reject stale completion",
    { skip: driver === "postgres" && !process.env.KP_PRIVATE_PG_BIN },
    async (t) => {
      const { workers, install } = require("../templates/core/jobs/workers");
      const sql = require("../templates/core/db/sql");
      let uri;
      if (driver === "postgres") {
        const pg = await require("./fixtures/private-postgres.cjs")(t);
        await pg.sql("CREATE DATABASE kp_tasks");
        uri = pg.uri("kp_tasks");
        t.diagnostic(pg.version);
      } else uri = path.join(temporary(t), "jobs.db");
      const connect = () => sql.connect({ driver, uri }, true);
      await connect();
      try {
        await install();
        await install();
        let clock = Date.parse("2026-12-01T00:00Z"),
          calls = 0;
        const attempts = [];
        const worker = (tenant) =>
          workers({
            tenant,
            now: () => clock,
            handlers: {
              report: async ({ id, tenant, attempt, due, progress }) => {
                assert.equal(id, "weekly");
                assert.equal(tenant, "east");
                calls++;
                attempts.push(due);
                await progress(40);
                if (attempt === 1) throw Error("private");
              },
            },
          });
        const first = worker("east"),
          second = worker("east");
        const spec = { id: "weekly", kind: "report", at: clock + 500, tries: 3, intervalMinutes: 1 };
        await assert.rejects(first.schedule({ ...spec, kind: "unknown" }));
        await first.schedule(spec);
        await second.schedule(spec);
        await assert.rejects(first.schedule({ ...spec, tries: 1 }));
        assert.deepEqual(await worker("west").status(), []);
        assert.equal(await first.runOnce(), false);
        await sql.disconnect();
        await connect();
        clock += 500;
        await Promise.all([first.runOnce(), second.runOnce()]);
        assert.equal(calls, 1);
        assert.equal((await first.status())[0].Status, "waiting");
        clock += 1000;
        await second.runOnce();
        assert.equal(calls, 2);
        const snapshot = await first.status();
        assert.doesNotMatch(JSON.stringify(snapshot), /Token|private/);
        assert.equal(attempts[0], attempts[1], "retries carry the original scheduled instant");
        assert.equal(snapshot[0].Progress, 100);
        clock += 61000;
        let release, started;
        const running = new Promise((r) => (started = r));
        const stuck = workers({
          tenant: "east",
          now: () => clock,
          handlers: {
            report: async () => {
              started();
              await new Promise((r) => (release = r));
            },
          },
        });
        const attempt = stuck.runOnce();
        await running;
        clock += 61000;
        await second.runOnce();
        clock += 1000;
        await second.runOnce();
        release();
        await assert.rejects(attempt);
        assert.equal(calls, 3);
        await first.cancel("weekly");
        assert.equal((await first.status())[0].Status, "cancelled");
        await assert.rejects(
          sql.transaction(async () => {
            await first.schedule({ ...spec, id: "rollback" });
            throw Error("abort");
          }),
          /abort/,
        );
        assert.equal((await first.status()).length, 1);
        await assert.rejects(sql.transaction(() => first.runOnce()));
        const progressWorker = workers({
          tenant: "north",
          now: () => clock,
          handlers: {
            report: async ({ progress }) => {
              await progress(70);
              await assert.rejects(progress(40));
              await assert.rejects(progress(101));
              throw Error("failed");
            },
          },
        });
        await progressWorker.schedule({ ...spec, tries: 1, intervalMinutes: 0 });
        await progressWorker.runOnce();
        assert.equal((await progressWorker.status())[0].Progress, 70);
        await progressWorker.retry(spec.id);
        assert.equal((await progressWorker.status())[0].Status, "waiting");
        assert.equal(await first.compact(++clock), 1);
        assert.deepEqual(await first.status(), []);

        // Stop a real worker after it has recorded progress. Only the lease
        // clock is simulated. The parent must not claim the same attempt.
        const recovered = [];
        const replacement = workers({
          tenant: "crash",
          now: () => clock,
          handlers: { report: async ({ due, attempt }) => recovered.push([due, attempt]) },
        });
        await replacement.schedule({ id: "report1", kind: "report", at: clock });
        const child = require("node:child_process").fork(require.resolve("./fixtures/worker-lease.cjs"), [], {
          silent: true,
        });
        const exited = require("node:events").once(child, "exit");
        let due;
        try {
          const message = require("node:events").once(child, "message", {
            signal: AbortSignal.timeout(15000),
          });
          child.send({ driver, uri, clock });
          [due] = await Promise.race([
            message,
            exited.then(() => {
              throw Error("Worker failed before reporting progress.");
            }),
          ]);
          assert.equal(due, new Date(clock).toISOString());
          assert.equal((await replacement.status())[0].Progress, 25);
        } finally {
          child.kill("SIGKILL");
          await exited;
        }
        assert.equal(await replacement.runOnce(), false);
        clock += 61000;
        assert.equal(await replacement.runOnce(), false);
        clock += 1000;
        assert.equal(await replacement.runOnce(), true);
        assert.deepEqual(recovered, [[due, 2]]);
        assert.equal((await replacement.status())[0].Status, "done");
        assert.equal(await replacement.runOnce(), false);
      } finally {
        await sql.disconnect();
      }
    },
  );
test("locale catalogues preserve minor units and regional calendar", () => {
  const { locale } = require("../templates/core/utils/locale");
  const sw = locale("sw", "TZ", "Africa/Dar_es_Salaam");
  assert.equal(sw.text("notice.due", { name: "A" }), "Kikumbusho cha A");
  assert.throws(() => sw.text("notice.due", {}));
  assert.equal(sw.money(-1234567890123456789n, "TZS", 2), "TZS -12,345,678,901,234,567.89");
  assert.equal(sw.date(new Date("2026-01-01T22:00Z")), "02/01/2026");
  assert.equal(locale("en", "US", "America/New_York").date(new Date("2026-01-01T02:00Z")), "12/31/2025");
  assert.throws(() => locale("en", "US", "no-such-zone"));
});
test("extension search verifies the whole directory before filtering, and help search covers both runtimes", (t) => {
  const root = temporary(t);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const env = {
    ...process.env,
    KIMEPOP_EXTENSION_KEYS: JSON.stringify({
      lab: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
    }),
  };
  const run = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
        cwd: root,
        env,
        stdio: "pipe",
      }),
    );
  for (const version of ["v1.3.0", "v1.10.0"]) {
    const manifest = Buffer.from(
      JSON.stringify({
        name: "codes",
        version,
        minimum: "v3.0.0",
        maximum: "v4.0.0",
        description: "Regional codes",
        fragment: { fields: { code: "string" } },
      }),
    );
    fs.writeFileSync(
      path.join(root, version + ".json"),
      JSON.stringify({
        key: "lab",
        manifest: manifest.toString("base64"),
        signature: sign(
          null,
          Buffer.concat([Buffer.from("kimepop-extension-v1\0"), manifest]),
          privateKey,
        ).toString("base64"),
      }),
    );
  }
  const result = run("extension", "search", root, "REGION");
  assert.deepEqual(
    result.map((r) => r.version),
    ["v1.10.0", "v1.3.0"],
  );
  assert.deepEqual(run("extension", "search", root, "unknown"), []);
  fs.writeFileSync(path.join(root, "bad.json"), "{}");
  assert.throws(() => run("extension", "search", root, "missing"));
  assert.ok(run("handbook", "relational").some((r) => r.path === "docs/PLATFORM-REGISTER.md"));
});

test("reviewed client labels require complete catalogues and exact placeholders", () => {
  const { locale } = require("../templates/core/utils/locale");
  const at = new Date("2026-06-30T22:00:00Z");
  const base = locale("sw", "TZ", "Africa/Dar_es_Salaam");
  const catalogue = {
    en: { "claim.title": "Claim for {{.name}}", "claim.send": "Submit" },
    sw: { "claim.title": "Dai la {{.name}}", "claim.send": "Wasilisha" },
  };
  const pack = base.withCatalogue(catalogue);
  const english = locale("en", "US", "America/New_York").withCatalogue(catalogue);
  assert.equal(pack.year(at, 7), 2026);
  assert.equal(english.year(at, 7), 2025);
  assert.throws(() => pack.year(at, 13));
  const keys = ["claim.title", "field.name"];
  const labels = pack.labels(keys, { name: "{{.other}}" });
  assert.deepEqual(labels, { "claim.title": "Dai la {{.other}}", "field.name": "Jina" });
  assert.equal(english.labels(["claim.send"])["claim.send"], "Submit");
  labels["field.name"] = "changed";
  catalogue.sw["claim.send"] = "changed";
  assert.equal(pack.text("claim.send"), "Wasilisha");
  assert.equal(pack.text("field.name"), "Jina");
  assert.throws(() => base.text("claim.send"));
  for (const bad of [[], ["claim.send", "claim.send"], ["unknown"], ["claim.title"]])
    assert.throws(() => pack.labels(bad));
  for (const bad of [
    { en: catalogue.en },
    { ...catalogue, xx: catalogue.sw },
    { ...catalogue, sw: { "claim.send": "Wasilisha" } },
    ...["{{.other}}", "{{if .name}}", "{{.name}", "{{.name}}{{.name}}", " "].map(text => ({
      ...catalogue, sw: { ...catalogue.sw, "claim.title": text },
    })),
    ...["field.name", "constructor", "claim..title"].map(key => ({ en: { [key]: "A" }, sw: { [key]: "B" } })),
  ]) assert.throws(() => base.withCatalogue(bad));
});
