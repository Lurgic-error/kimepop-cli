// Isolated deployment drill. The runner cannot accept a destination or a
// project from the caller. Test-only keys and Git history live in a temp dir.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomUUID, sign, createHash, generateKeyPairSync } = require("node:crypto");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

for (const go of [true, false])
  test(
    (go ? "Go" : "Node") + " promotes two signed builds and rolls back the live local API",
    { timeout: 900000 },
    async (t) => {
      const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-drill-")));
      const root = path.join(tmp, "demo");
      const stateDir = path.join(tmp, "state");
      const target = path.join(tmp, "isolated");
      const runner = path.join(tmp, "runner");
      const old = { ...process.env };
      t.after(() => {
        process.env = old;
        fs.rmSync(tmp, { recursive: true, force: true });
      });
      fs.mkdirSync(stateDir, { mode: 0o700 });
      fs.mkdirSync(target, { mode: 0o700 });
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
      const database = path.join(target, "demo.db");
      const env = () => ({
        ...process.env,
        AUTH_MODE: "dev",
        NODE_ENV: "test",
        APP_ENV: "development",
        DB_DRIVER: "sqlite",
        DATABASE_URL: database,
        LOG_LEVEL: "silent",
        GOMAXPROCS: "1",
        GOPROXY: "off",
      });
      const run = (cwd, ...args) =>
        execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe", env: env() });
      run(tmp, "new", "demo", "--db", "sqlite");
      run(root, "m", "ticket", "-f", "name:string!");
      if (go) {
        run(root, "migrate", "create", "initial");
        run(root, "migrate", "apply");
      } else {
        execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env: env(), stdio: "pipe" });
        execFileSync(
          "npm",
          ["install", "--package-lock-only", "--offline", "--no-audit", "--ignore-scripts"],
          { cwd: root, stdio: "pipe" },
        );
        const entry = path.join(root, "src/index.js");
        const source = fs.readFileSync(entry, "utf8");
        assert.ok(source.includes("app.listen(config.app.port,"));
        fs.writeFileSync(
          entry,
          source.replace("app.listen(config.app.port,", 'app.listen(config.app.port, "127.0.0.1",'),
        );
        fs.writeFileSync(path.join(root, "src/docs/private.css"), "/* exclude from releases */");
      }
      const git = (...args) =>
        execFileSync(
          "git",
          [
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "user.name=Local Fixture",
            "-c",
            "user.email=ops@example.invalid",
            ...args,
          ],
          { cwd: root, stdio: "pipe" },
        )
          .toString()
          .trim();
      git("init", "-q");
      const keys = generateKeyPairSync("ed25519");
      const approver = generateKeyPairSync("ed25519");
      const resultKeys = generateKeyPairSync("ed25519");
      const environment = {
        KIMEPOP_RELEASE_APPROVAL_KEY: approver.publicKey
          .export({ type: "spki", format: "der" })
          .subarray(-32)
          .toString("base64"),
        KIMEPOP_RELEASE_RESULT_KEY: resultKeys.publicKey
          .export({ type: "spki", format: "der" })
          .subarray(-32)
          .toString("base64"),
        KIMEPOP_RELEASE_SIGNING_SEED: keys.privateKey
          .export({ type: "pkcs8", format: "der" })
          .subarray(-32)
          .toString("base64"),
        KIMEPOP_RELEASE_KEY: keys.publicKey
          .export({ type: "spki", format: "der" })
          .subarray(-32)
          .toString("base64"),
        KIMEPOP_RELEASE_RUNNER: runner,
      };
      Object.assign(process.env, environment);
      delete process.env.KIMEPOP_GUI_RELEASES;
      const { read } = require("../gui/project")(root, cli);
      const service = require("../gui/operations")({ root, stateDir, read, cli, env });
      t.after(() => service.close());
      const send = (action, more = {}) =>
        service.handle({ action, revision: read().revision, id: randomUUID(), ...more });
      const status = () => service.handle({ action: "status" });
      const task = async (action, more, expected = "Passed") => {
        const id = randomUUID();
        await send(action, { ...more, id, confirmed: true });
        for (;;) {
          const current = await status();
          const run = current.runs.find((r) => r.id === id);
          if (run?.finished) {
            assert.equal(run.status, expected, JSON.stringify(run));
            return current;
          }
          await new Promise((ok) => setTimeout(ok, 200));
        }
      };
      const file = path.join(root, go ? "main.go" : "src/app.js");
      const original = fs.readFileSync(file, "utf8");
      const inject = (label) =>
        go
          ? original.replace(
              "server := &http.Server",
              `originalHandler:=handler
 handler=http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){ w.Header().Set("X-Local-Build","${label}"); originalHandler.ServeHTTP(w,r) })
 server := &http.Server`,
            )
          : original.replace(
              "app.use(helmet());",
              `app.use((req,res,next)=>{res.set("X-Local-Build","${label}");next()});\n  app.use(helmet());`,
            );
      const build = async (label) => {
        assert.ok(inject(label).includes("X-Local-Build"));
        fs.writeFileSync(file, inject(label));
        git("add", ".");
        git("commit", "-qm", "Isolated local candidate " + label);
        const r = (await task("release", { versionName: label })).releases[0];
        assert.equal(r.commit, git("rev-parse", "HEAD"));
        if (!go) {
          const artifact = fs.readFileSync(path.join(stateDir, "releases", r.id, "service.zip"));
          const files = require("fflate").unzipSync(artifact);
          assert.deepEqual(Object.keys(files).filter((name) => name.endsWith(".css")).sort(), [
            "src/docs/explorer.css",
            "src/docs/swagger.css",
          ]);
          for (const name of ["swagger.css", "explorer.css", "swagger-interactions.js", "explorer.js"]) {
            const asset = "src/docs/" + name;
            assert.deepEqual(Buffer.from(files[asset]), fs.readFileSync(path.join(root, asset)));
          }
        }
        return r;
      };
      const config = {
        go,
        target,
        database,
        dependencyPath: process.env.NODE_PATH || "",
        fflate: require.resolve("fflate"),
      };
      const program =
        "#!" +
        process.execPath +
        "\n(" +
        launch.toString() +
        ")(" +
        JSON.stringify(config) +
        ").catch(()=>process.exitCode=1);\n";
      fs.writeFileSync(runner, program, { flag: "wx", mode: 0o700 });
      const start = async (release, action, id) => {
        const approval = {
          id,
          action,
          project: "demo",
          environment: "local",
          artifact: release.sha256,
          commit: release.commit,
          runner: hash(program),
          expires: new Date(Date.now() + 300000).toISOString(),
        };
        const raw = Buffer.from(JSON.stringify(approval));
        const packet = (author) => ({
          approval: raw.toString("base64"),
          signature: sign(
            null,
            Buffer.concat([Buffer.from("kimepop-release-v1\0"), raw]),
            author.privateKey,
          ).toString("base64"),
        });
        const plan = (author = approver) =>
          send("planRelease", { direction: action, packet: packet(author), release: release.id });
        await assert.rejects(plan(keys));
        await assert.rejects(plan(resultKeys));
        if (id === "first") {
          for (const invalid of [
            "",
            "malformed",
            environment.KIMEPOP_RELEASE_KEY,
            environment.KIMEPOP_RELEASE_RESULT_KEY,
          ]) {
            process.env.KIMEPOP_RELEASE_APPROVAL_KEY = invalid;
            await assert.rejects(plan(keys));
            await assert.rejects(plan(resultKeys));
          }
          process.env.KIMEPOP_RELEASE_APPROVAL_KEY = environment.KIMEPOP_RELEASE_APPROVAL_KEY;
        }
        const review = await plan();
        assert.equal(
          review.approvalAuthority,
          hash(Buffer.from(environment.KIMEPOP_RELEASE_APPROVAL_KEY, "base64")),
        );
        const input = { review: review.id, environment: "local" };
        await assert.rejects(send("execute", { ...input, confirmed: true }));
        process.env.KIMEPOP_GUI_RELEASES = "enabled";
        const interrupted = id === "verifyFixture";
        const outcome = await task("execute", input, interrupted ? "Outcome unknown" : "Passed");
        const durable = JSON.parse(fs.readFileSync(path.join(stateDir, "operations.json")));
        const receipt = durable.runs.find((r) => r.release?.approval === id);
        assert.equal(receipt.releasePhase, "dispatch");
        assert.equal(receipt.release.approvalAuthority, review.approvalAuthority);
        delete process.env.KIMEPOP_GUI_RELEASES;
        await assert.rejects(plan());
        const result = JSON.parse(fs.readFileSync(path.join(target, "active.json")));
        assert.deepEqual(result, {
          id,
          action,
          version: release.version,
          commit: release.commit,
          digest: release.sha256,
          health: 200,
          created: 201,
          priorRecord: id !== "first",
        });
        if (interrupted) {
          const before = fs.readFileSync(path.join(target, "invocations.log"), "utf8");
          const run = outcome.runs.find((r) => r.release?.approval === id);
          const data = Buffer.from(
            JSON.stringify({
              run: run.id,
              approval: id,
              action,
              project: approval.project,
              environment: approval.environment,
              commit: result.commit,
              artifact: result.digest,
              runner: approval.runner,
              status: "applied",
              completedAt: new Date().toISOString(),
            }),
          );
          const packet = {
            result: data.toString("base64"),
            signature: sign(
              null,
              Buffer.concat([Buffer.from("kimepop-release-result-v1\0"), data]),
              resultKeys.privateKey,
            ).toString("base64"),
          };
          const input = { run: run.id, packet };
          const { authority, digest } = await send("inspectResult", input);
          const saved = await send("resolveResult", { ...input, authority, digest, confirmed: true });
          assert.equal(saved.runs.find((r) => r.id === run.id).result.status, "applied");
          assert.equal(fs.readFileSync(path.join(target, "invocations.log"), "utf8"), before);
          await assert.rejects(plan());
          result.reconciled = true;
        }
        return result;
      };
      const first = await build("v1.0.0");
      const one = await start(first, "deploy", "first");
      const next = await build("v2.0.0");
      assert.notEqual(first.sha256, next.sha256);
      const two = await start(next, "deploy", "second");
      const interrupted = await start(next, "deploy", "verifyFixture");
      const rollback = await start(first, "rollback", "restore");
      assert.deepEqual(fs.readFileSync(path.join(target, "invocations.log"), "utf8").trim().split("\n"), [
        "first",
        "second",
        "verifyFixture",
        "restore",
      ]);
      assert.equal(git("rev-parse", "HEAD"), next.commit);
      assert.equal(git("status", "--porcelain"), "");
      if (process.env.KP_EVIDENCE)
        fs.writeFileSync(
          path.join(process.env.KP_EVIDENCE, "rollout-" + (go ? "go" : "node") + ".json"),
          JSON.stringify({ one, two, interrupted, rollback }, null, 2),
        );
    },
  );

// Copied into a private executable and bound to the test approvals by digest.
// Runs only against the generated fixture in a disposable loopback slot.
async function launch({ go, target, database, dependencyPath, fflate }) {
  const fs = require("node:fs"),
    path = require("node:path"),
    net = require("node:net");
  const assert = require("node:assert/strict");
  const { spawn } = require("node:child_process");
  const { once } = require("node:events");
  const [action, project, environment, id, commit, digest] = process.argv.slice(2);
  if (
    project !== "demo" ||
    environment !== "local" ||
    !["first", "second", "verifyFixture", "restore"].includes(id) ||
    action !== (id === "restore" ? "rollback" : "deploy")
  )
    throw Error();
  const bytes = fs.readFileSync(0);
  assert.equal(require("node:crypto").createHash("sha256").update(bytes).digest("hex"), digest);
  const cwd = path.join(target, id);
  fs.mkdirSync(cwd, { mode: 0o700 });
  const binary = path.join(cwd, "api");
  if (go) fs.writeFileSync(binary, bytes, { mode: 0o700, flag: "wx" });
  else {
    for (const [name, body] of Object.entries(require(fflate).unzipSync(bytes))) {
      if (!/^(?:src\/[A-Za-z0-9_./-]+|package(?:-lock)?\.json)$/.test(name) || name.includes(".."))
        throw Error();
      const file = path.join(cwd, name);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, body, { mode: 0o600, flag: "wx" });
    }
  }
  const slot = net.createServer();
  slot.listen(0, "127.0.0.1");
  await once(slot, "listening");
  const port = slot.address().port;
  await new Promise((ok) => slot.close(ok));
  const version = ["second", "verifyFixture"].includes(id) ? "v2.0.0" : "v1.0.0";
  const env = {
    AUTH_MODE: "dev",
    APP_ENV: "development",
    NODE_ENV: "test",
    DB_DRIVER: "sqlite",
    DATABASE_URL: database,
    LOG_LEVEL: "silent",
    HOST: "127.0.0.1",
    PORT: String(port),
    GOMAXPROCS: "1",
    NODE_PATH: dependencyPath,
  };
  const processChild = spawn(go ? binary : process.execPath, go ? [] : ["src/index.js"], {
    cwd,
    env,
    stdio: "ignore",
  });
  const done = once(processChild, "close");
  const request = (route, options = {}) =>
    fetch("http://127.0.0.1:" + port + route, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
  try {
    let health;
    // A cold Node service can take more than ten seconds to load its drivers
    // during parallel builds. Poll only the read-only probe, never the rollout.
    const readyBy = performance.now() + 60_000;
    while (performance.now() < readyBy) {
      if (processChild.exitCode !== null || processChild.signalCode !== null)
        throw Error("The local release exited before its health check.");
      try {
        health = await request("/health");
        break;
      } catch (error) {
        if (error.cause?.code !== "ECONNREFUSED") throw error;
        await new Promise((ok) => setTimeout(ok, 100));
      }
    }
    assert.ok(health, "The local release did not start listening within 60 seconds.");
    assert.equal(health.status, 200);
    assert.equal(health.headers.get("X-Local-Build"), version);
    if (!go) {
      for (const route of ["/docs/", "/docs/kimepop-explorer.css", "/docs/kimepop-explorer.js", "/docs/kimepop-interactions.js"]) {
        const response = await request(route);
        assert.equal(response.status, 200);
        assert.ok((await response.text()).length);
      }
    }
    const marker = path.join(target, "ticket.json");
    const priorRecord = fs.existsSync(marker);
    if (priorRecord) {
      const response = await request(
        "/api/v1/tickets/" + encodeURIComponent(JSON.parse(fs.readFileSync(marker)).id),
      );
      assert.equal(response.status, 200);
      assert.equal((await response.json()).data.name, "first");
    }
    const created = await request("/api/v1/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: id }),
    });
    assert.equal(created.status, 201);
    const record = (await created.json()).data;
    assert.equal(record.name, id);
    assert.ok(record.ticketId);
    if (!priorRecord)
      fs.writeFileSync(marker, JSON.stringify({ id: record.ticketId }), { mode: 0o600, flag: "wx" });
    const file = path.join(target, "current-" + id + ".json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        id,
        action,
        version,
        commit,
        digest,
        health: health.status,
        created: created.status,
        priorRecord,
      }),
      { flag: "wx", mode: 0o600 },
    );
    fs.renameSync(file, path.join(target, "active.json"));
    fs.appendFileSync(path.join(target, "invocations.log"), id + "\n", { mode: 0o600 });
    if (id === "verifyFixture") process.exitCode = 17;
  } finally {
    processChild.kill("SIGTERM");
    const timeout = setTimeout(() => processChild.kill("SIGKILL"), 12000);
    await done;
    clearTimeout(timeout);
  }
}
