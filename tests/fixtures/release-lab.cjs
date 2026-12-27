// Each case owns synthetic source, a synthetic local console, and its own
// throwaway artifact and approval keys. Never select a caller's project.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash, randomUUID, generateKeyPairSync, sign } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");
const { host } = require("./source-history.cjs");
const { browserType } = require("../browser/fixture-engine.cjs");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

async function lab(t, options = {}) {
  const previous = process.env;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-release-check-")));
  const root = path.join(dir, "desk");
  const database = path.join(options.localDatabase ? root : dir, "desk.db");
  const home = path.join(dir, "private");
  const stateDir = path.join(home, digest(root));
  const invocations = path.join(dir, "invocations");
  const runner = path.join(dir, "fixture");
  const keys = generateKeyPairSync("ed25519");
  const approver = generateKeyPairSync("ed25519");
  const witness = generateKeyPairSync("ed25519");
  const publicKey = (k) =>
    k.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
  let gui, browser;
  t.after(async () => {
    try {
      await browser?.close();
      await gui?.close();
    } finally {
      process.env = previous;
      fs.rmSync(dir, { force: true, recursive: true });
    }
  });
  // A successful invocation consumes bytes and records only its local action.
  // It cannot publish a file, launch a service or contact a provider.
  fs.writeFileSync(
    runner,
    "#!" +
      process.execPath +
      "\n" +
      "const fs = require('node:fs'); fs.readFileSync(0); fs.appendFileSync(" +
      JSON.stringify(invocations) +
      ",process.argv[2]+'\\n');\nif(process.argv[5].startsWith('unconfirmed-'))process.exitCode=1;\n",
    { mode: 0o700 },
  );
  process.env = {
    ...testEnvironment(previous, dir),
    KIMEPOP_GUI_HOME: home,
    ...(go && { KIMEPOP_GO: go, KIMEPOP_GUI_TEST_GO: go }),
    AUTH_MODE: "dev",
    APP_ENV: "development",
    NODE_ENV: "test",
    DB_DRIVER: "sqlite",
    DATABASE_URL: database,
    LOG_LEVEL: "silent",
    GOPROXY: "off",
    GOTOOLCHAIN: "local",
    ...(options.signed && {
      KIMEPOP_RELEASE_SIGNING_SEED: keys.privateKey
        .export({ type: "pkcs8", format: "der" })
        .subarray(-32)
        .toString("base64"),
      KIMEPOP_RELEASE_KEY: publicKey(keys),
      KIMEPOP_RELEASE_APPROVAL_KEY: publicKey(approver),
      KIMEPOP_RELEASE_RESULT_KEY: publicKey(witness),
      KIMEPOP_RELEASE_RUNNER: runner,
      KIMEPOP_GUI_RELEASES: "enabled",
    }),
  };
  const cli = options.node ? [process.execPath, require.resolve("../../bin/cli")] : [go];
  const run = (cwd, ...argv) => execFileSync(argv[0], argv.slice(1), { cwd, stdio: "pipe", timeout: 120000 });
  const git = (...argv) =>
    run(
      root,
      "git",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=local@example.invalid",
      "-c",
      "commit.gpgSign=false",
      ...argv,
    )
      .toString()
      .trim();
  run(dir, ...cli, "new", "desk", "--db", "sqlite");
  run(root, ...cli, "m", "item", "-f", "title:string!");
  if (options.signed) {
    run(root, ...cli, "migrate", "create", "initial");
    run(root, ...cli, "migrate", "apply");
    if (options.nodeRelease)
      run(
        root,
        "npm",
        "install",
        "--offline",
        "--package-lock-only",
        "--ignore-scripts",
        "--no-audit",
        "--logs-max=0",
        ...(previous.npm_config_cache ? ["--cache", previous.npm_config_cache] : []),
      );
    git("init", "--quiet");
    git("add", "-A");
    git("commit", "--quiet", "-m", "Local build");
  } else {
    fs.mkdirSync(path.join(root, "bin"), { recursive: true });
    fs.writeFileSync(path.join(root, "bin", "desk"), "authored binary");
    fs.writeFileSync(path.join(root, "bin", "desk.zip"), "authored package");
  }
  gui = await host(root);
  const project = () => gui.request("/project");
  const { revision } = await project();
  const call = (action, fields = {}, code = 200) =>
    gui.request("/operations", { action, revision, ...fields }, code);
  const status = () => gui.request("/operations", { action: "status" });
  const reserve = async (operation) =>
    (await gui.request("/operations", { action: "reserveOperation", operation })).id;
  async function submit(action, fields = {}, code = 200) {
    const id = await reserve(action);
    await call(action, { confirmed: true, prepared: true, id, ...fields }, code);
    return id;
  }
  async function completed(id, expected = "Passed") {
    const end = Date.now() + 300000;
    while (Date.now() < end) {
      const state = await status();
      const run = state.runs.find((r) => r.id === id);
      if (run?.finished) {
        assert.equal(run.status, expected, run.title + " returned " + run.status);
        return run;
      }
      await wait(180);
    }
    assert.fail("The local run did not finish.");
  }
  async function release() {
    await completed(await submit("release", { versionName: "v1.2.3" }));
    const [artifact] = (await status()).releases;
    assert.equal(artifact.commit, git("rev-parse", "HEAD"));
    return artifact;
  }
  async function outcome(artifact, action, unconfirmed = false) {
    const env = "local";
    const current = (await project()).revision;
    const signed = {
      id: (unconfirmed ? "unconfirmed-" : "fixture-") + action,
      project: "desk",
      environment: env,
      action,
      commit: artifact.commit,
      artifact: artifact.sha256,
      runner: digest(fs.readFileSync(runner)),
      expires: new Date(Date.now() + 90000).toISOString(),
    };
    const raw = Buffer.from(JSON.stringify(signed));
    const packet = {
      approval: raw.toString("base64"),
      signature: sign(
        null,
        Buffer.concat([Buffer.from("kimepop-release-v1\0"), raw]),
        approver.privateKey,
      ).toString("base64"),
    };
    const review = await call("planRelease", {
      release: artifact.id,
      direction: action,
      packet,
      revision: current,
    });
    return completed(
      await submit("execute", { review: review.id, environment: env, revision: current }),
      unconfirmed ? "Outcome unknown" : "Passed",
    );
  }
  function attestation(run) {
    const { approval, action, project, environment, commit, artifact, runner } = run.release;
    const body = Buffer.from(
      JSON.stringify({
        run: run.id,
        approval,
        action,
        project,
        environment,
        commit,
        artifact,
        runner,
        status: "applied",
        completedAt: new Date().toISOString(),
      }),
    );
    return {
      result: body.toString("base64"),
      signature: sign(
        null,
        Buffer.concat([Buffer.from("kimepop-release-result-v1\0"), body]),
        witness.privateKey,
      ).toString("base64"),
    };
  }
  async function open(view = "releases") {
    assert.ok(["releases", "plugins"].includes(view));
    browser ??= await browserType.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    await page.goto(gui.origin + "/?view=" + view + "#project=" + gui.session);
    await button(page, view === "releases" ? "Build release" : "Verify extensions").waitFor();
    const shot = async (name) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      if (previous.KP_EVIDENCE)
        await page.screenshot({ path: path.join(previous.KP_EVIDENCE, name + ".png") });
    };
    return { page, errors, shot };
  }
  return {
    root,
    dir,
    database,
    stateDir,
    invocations,
    git,
    project,
    revision,
    call,
    status,
    reserve,
    submit,
    completed,
    release,
    outcome,
    attestation,
    open,
    get session() {
      return gui.session;
    },
    get origin() {
      return gui.origin;
    },
    restart: async () => {
      await gui.close();
      gui = await host(root);
    },
  };
}
module.exports = { lab, go, digest, button };
