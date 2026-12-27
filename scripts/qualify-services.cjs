// Rehearse two short-lived, locally generated services. No target URL,
// deployment agent, customer credentials or network database is accepted.
"use strict";
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { service } = require("../tests/fixtures/workflow-service.cjs");
const cwd = path.resolve(__dirname, "..");
const workload = Object.freeze({
  version: 1,
  database: "sqlite",
  transport: "loopback-http",
  authorization: "jwt-creator",
  records: 100,
  reads: 100,
  warmupReads: 5,
  limit: 25,
  concurrency: 1,
});
const relationalWorkload = Object.freeze({ ...workload, storage: "relational" });
const checks = { denied: true, isolated: true, restart: true, integrity: true };
function summarize(samples, count) {
  if (
    !Array.isArray(samples) ||
    samples.length !== count ||
    !count ||
    !samples.every((x) => Number.isFinite(x) && x >= 0)
  )
    throw Error("Invalid timing sample.");
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = (p) => Math.round(sorted[Math.ceil(p * count) - 1] * 1000) / 1000;
  return { requests: count, p50ms: rank(0.5), p95ms: rank(0.95), p99ms: rank(0.99), maxMs: rank(1) };
}
function timings(samples) {
  return {
    create: summarize(samples.create, workload.records),
    list: summarize(samples.list, workload.reads),
  };
}
// Never copy arbitrary externally supplied metadata into the evidence.
function compare(external, expected = workload) {
  if (
    external.runtime !== "django" ||
    typeof external.version !== "string" ||
    !/^\d{1,3}\.\d{1,3}(?:\.\d{1,3})?$/.test(external.version)
  )
    throw Error("Check Django version.");
  assert.deepEqual(external.workload, expected);
  assert.deepEqual(external.checks, checks);
  return { runtime: "django", version: external.version, source: "supplied", ...timings(external.samples) };
}
function verifyComparison(reports) {
  assert.ok(reports.length >= 2);
  let baseline;
  for (const r of reports) {
    assert.deepEqual(r.workload, relationalWorkload);
    assert.match(r.base, /^[0-9a-f]{40}$/);
    assert.equal(r.django.source, "measured");
    assert.match(r.django.version, /^\d+\.\d+\.\d+$/);
    const services = [...r.generatedServices, r.django];
    assert.deepEqual(
      services.map((x) => x.runtime),
      ["go", "node", "django"],
    );
    const sources = services.map((x) => {
      const digest = x.runtime === "django" ? x.sha256 : x.generated.sha256;
      assert.match(digest, /^[0-9a-f]{64}$/);
      assert.match(x.sqlite, /^\d+\.\d+\.\d+$/);
      assert.deepEqual(x.checks, checks);
      assert.deepEqual(x.concurrentUpdates, [200, 409]);
      assert.equal(x.reopened, workload.records);
      assert.deepEqual({ create: x.create, list: x.list }, timings(x.samples));
      return [digest, x.sqlite];
    });
    const identity = [r.base, r.environment, r.django.version, sources];
    baseline ??= identity;
    assert.deepEqual(identity, baseline);
  }
}
function sqliteVersion(file) {
  // SQLite database header offset 96 records the last writer's library version.
  const fd = fs.openSync(file, "r");
  const bytes = Buffer.alloc(4);
  try {
    assert.equal(fs.readSync(fd, bytes, 0, 4, 96), 4);
  } finally {
    fs.closeSync(fd);
  }
  const version = bytes.readUInt32BE();
  assert.ok(version >= 3000000);
  return [Math.floor(version / 1000000), Math.floor(version / 1000) % 1000, version % 1000].join(".");
}
function generatedDigest(root) {
  const hash = createHash("sha256");
  let files = 0;
  function visit(relative) {
    for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
      if (name.startsWith(".") || name === "node_modules") continue;
      const file = path.join(relative, name),
        absolute = path.join(root, file);
      const entry = fs.lstatSync(absolute);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && /(?:\.(?:go|m?js)|^go\.(?:mod|sum)|^package(?:-lock)?\.json)$/.test(file)) {
        hash
          .update(file)
          .update("\0")
          .update(createHash("sha256").update(fs.readFileSync(absolute)).digest());
        files++;
      }
    }
  }
  visit("");
  assert.ok(files);
  return { files, sha256: hash.digest("hex") };
}
const { fixture, fixtureInfo } = require("./benchmark-fixture.cjs");
function verifyPage(rows, expected, count) {
  assert.ok(Array.isArray(rows));
  assert.equal(rows.length, count);
  assert.equal(new Set(rows.map((r) => r.claimId)).size, count);
  for (const r of rows) {
    assert.ok(expected.has(r.claimId));
    assert.equal(r.quantity, expected.get(r.claimId));
  }
}
function updatedQuantity(results, id, submitted) {
  assert.equal(results.length, submitted.length);
  const winners = results.filter((r) => r.code === 200);
  assert.equal(winners.length, 1);
  assert.ok(results.every((r) => [200, 409, 412].includes(r.code)));
  const { claimId, quantity } = winners[0].data;
  assert.equal(claimId, id);
  assert.equal(quantity, submitted[results.indexOf(winners[0])]);
  return quantity;
}
async function run(runtime, profile, external) {
  const cleanup = [];
  try {
    const { env, design, server, request, root, reference } = external
      ? await fixture(external, cleanup)
      : await service({ after: (fn) => cleanup.unshift(fn), diagnostic() {} }, runtime, (m) => {
          m.behavior = { recordScope: "creator" };
          if (profile.storage) m.behavior.storage = profile.storage;
          m.statuses = [];
          m.fields = [m.fields[0]];
        });
    const generated = reference ? undefined : generatedDigest(root);
    const jwt = require("jsonwebtoken").sign({ userId: "maker", permissions: ["claim:*"] }, env.JWT_SECRET, {
      expiresIn: "5m",
    });
    const headers = { Authorization: "Bearer " + jwt, "Content-Type": "application/json" };
    const list = "?page=1&limit=" + workload.limit;
    const samples = { create: [], list: [] };
    const created = new Map();
    async function measure(quantity) {
      const post = quantity !== undefined;
      const url = server.origin() + "/api/v1/claims" + (post ? "" : list);
      const options = {
        method: post ? "POST" : "GET",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      };
      if (post) options.body = JSON.stringify({ quantity });
      const start = performance.now();
      const result = await fetch(url, options);
      const { data, meta } = await result.json();
      const elapsed = performance.now() - start;
      assert.equal(result.status, post ? 201 : 200);
      if (post) {
        assert.ok(data.claimId && !created.has(data.claimId));
        assert.equal(data.quantity, quantity);
        created.set(data.claimId, quantity);
      } else {
        assert.equal(meta.total, created.size);
        verifyPage(data, created, Math.min(created.size, workload.limit));
      }
      return elapsed;
    }
    assert.equal((await request("visitor", "POST", "", { quantity: 99 }, ["claim:read"])).code, 403);
    for (let i = 0; i < workload.warmupReads; i++) await measure();
    for (let i = 1; i <= workload.records; i++) samples.create.push(await measure(i));
    for (let i = 0; i < workload.reads; i++) samples.list.push(await measure());
    const [first] = created.keys();
    assert.equal((await request("other", "GET")).meta.total, 0);
    assert.ok([403, 404].includes((await request("other", "GET", "/" + first)).code));
    const race = await Promise.all(
      [101, 102].map((quantity) => request("maker", "PATCH", "/" + first, { quantity, version: 1 })),
    );
    created.set(first, updatedQuantity(race, first, [101, 102]));
    assert.equal(await server.stop(), true);
    const sqlite = sqliteVersion(env.DATABASE_URL);
    const db = require("better-sqlite3")(env.DATABASE_URL, { readonly: true, fileMustExist: true });
    try {
      if (profile.storage === "relational") {
        const typed = db.prepare("SELECT quantity FROM kp_native_claim ORDER BY quantity").all();
        assert.deepEqual(
          typed.map((r) => r.quantity),
          [...created.values()].sort((a, b) => a - b),
        );
      }
      assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
      assert.equal(db.pragma("foreign_key_check").length, 0);
    } finally {
      db.close();
    }
    await server.start(design, "test", new AbortController().signal, []);
    const seen = new Set();
    for (let page = 1; page <= Math.ceil(workload.records / workload.limit); page++) {
      const response = await request("maker", "GET", "?page=" + page + "&limit=" + workload.limit);
      assert.equal(response.code, 200);
      assert.equal(response.meta.total, workload.records);
      verifyPage(response.data, created, Math.min(workload.limit, created.size - seen.size));
      for (const r of response.data) {
        assert.ok(created.has(r.claimId) && !seen.has(r.claimId));
        assert.equal(r.quantity, created.get(r.claimId));
        seen.add(r.claimId);
      }
    }
    assert.equal(seen.size, created.size);
    assert.equal((await request("maker", "GET", "/" + first)).data.version, 2);
    assert.equal(await server.stop(), true);
    return {
      runtime,
      ...reference,
      generated,
      sqlite,
      checks,
      concurrentUpdates: race.map((r) => r.code).sort(),
      reopened: seen.size,
      ...timings(samples),
      samples,
    };
  } finally {
    const failures = [];
    for (const close of cleanup)
      try {
        await close();
      } catch {
        failures.push(true);
      }
    if (failures.length) throw Error("Fixture cleanup failed.");
  }
}

async function main(args) {
  const native = args[0] === "--relational";
  const [file, reference, ...extra] = native ? args.slice(1) : args;
  const external = reference === "--django-fixture" ? extra.shift() : undefined;
  if (reference === "--django-fixture" && (!native || !external))
    throw Error("A fixture requires the relational workload and an absolute executable path.");
  const profile = native ? relationalWorkload : workload;
  if (!file || extra.length || fs.existsSync(file)) throw Error("Choose a new result path.");
  let django;
  if (reference && !external) {
    const info = fs.lstatSync(reference);
    if (!info.isFile() || info.size > 65536) throw Error("Supply a small regular file.");
    django = compare(JSON.parse(fs.readFileSync(reference, "utf8")), profile);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-qualify-"));
  const command = (cmd, args) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  try {
    const base = command("git", ["rev-parse", "HEAD"]);
    process.env.KIMEPOP_GUI_TEST_GO = path.join(tmp, "kimepop-go");
    command("go", ["build", "-o", process.env.KIMEPOP_GUI_TEST_GO, "./cmd/kimepop-go"]);
    const report = {
      started: new Date().toISOString(),
      base,
      modified: !!command("git", ["status", "--porcelain"]),
      environment: {
        node: process.version,
        go: command("go", ["version"]),
        os: process.platform,
        arch: process.arch,
      },
      workload: profile,
      generatedServices: [],
      django: django ?? null,
    };
    for (const runtime of ["go", "node"]) {
      console.log("Checking " + runtime + " locally…");
      report.generatedServices.push(await run(runtime, profile));
    }
    if (external) report.django = await run("django", profile, external);
    report.finished = new Date().toISOString();
    fs.writeFileSync(file, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log("Recorded local measurements. Deployment remains unverified.");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
module.exports = {
  summarize,
  workload,
  relationalWorkload,
  compare,
  sqliteVersion,
  fixtureInfo,
  verifyPage,
  updatedQuantity,
  verifyComparison,
};
if (require.main === module)
  main(process.argv.slice(2)).catch((error) => {
    const frame = error.stack?.split("\n").find((s) => s.includes("qualify-services.cjs:"));
    const line = frame?.match(/qualify-services.cjs:(\d+)/)?.[1];
    console.error(
      "Local checks failed" + (line ? " at line " + line : "") + ". No passing report was produced.",
    );
    process.exitCode = 1;
  });
