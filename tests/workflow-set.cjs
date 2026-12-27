// Structural graph replacement must stay independent from service execution.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { testEnvironment } = require("../scripts/verify-gui.cjs");
const project = require("../gui/project");
const node = [process.execPath, require.resolve("../bin/cli.js")];
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const rel = "src/modules/ticket/ticket.spec.js";
const states = ["draft", "review", "approved"];
const edgeFile = "edges.json";
const replacement = { draft: ["review"], review: ["approved"] };
const normalized = { ...replacement, approved: [] };
const prefix = '/* local author */\n"use strict";\nmodule.exports = ';

function tree(dir) {
  const digest = createHash("sha256");
  for (const name of fs.readdirSync(dir, { recursive: true }).sort()) {
    const file = path.join(dir, name);
    const info = fs.lstatSync(file);
    digest.update(JSON.stringify([name, info.mode]));
    if (info.isFile()) digest.update(fs.readFileSync(file));
    else if (info.isSymbolicLink()) digest.update(fs.readlinkSync(file));
  }
  return digest.digest("hex");
}

function setup(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-set-"));
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }));
  const env = testEnvironment(process.env, cwd);
  const put = (name, data) => {
    const file = path.join(cwd, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
  };
  const raw = {
    name: "ticket",
    fields: { subject: "string" },
    statuses: states,
    permissions: { read: "support:read" },
  };
  fs.mkdirSync(path.join(cwd, "src/core"), { recursive: true });
  put(".kimepop/state.json", {});
  put("package.json", { name: "support", kimepop: { database: "sqlite" } });
  put("kimepop.config.js", 'require("node:fs").writeFileSync("unexpected","private-fixture");');
  put(rel, prefix + JSON.stringify(raw) + ";\n");
  put(edgeFile, replacement);
  const call = (ok, ...args) => {
    const result = spawnSync(node[0], [node[1], ...args], { cwd, env, encoding: "utf8", timeout: 60000 });
    assert.ok(!result.error && result.status !== null, "CLI completed");
    assert.equal(result.status === 0, ok, "workflow set exit status");
    assert.ok(
      ![cwd, "private-fixture", "module.exports"].some((text) =>
        (result.stdout + result.stderr).includes(text),
      ),
    );
    if (!ok) assert.equal(result.stdout, "");
    return ok ? result.stdout : result.stderr;
  };
  const set = (...args) => call(true, "workflow", "set", "ticket", edgeFile, ...args);
  return { cwd, raw, put, call, set };
}

test("Node workflow set previews without writing and reopens the saved graph in the GUI host", (t) => {
  const { cwd, set, call } = setup(t);
  const before = tree(cwd);
  const file = path.join(cwd, rel);
  const initial = fs.readFileSync(file, "utf8");
  const preview = set("--dry-run");
  assert.match(preview, /would update .*ticket\.spec\.js/i);
  assert.match(preview, /approved/);
  assert.equal(tree(cwd), before);
  const written = set();
  assert.match(written, /updated .*ticket\.spec\.js.*generate/is);
  const backup = written.match(/\.kimepop\/\.gui-backups\/[a-f0-9-]+/i)?.[0];
  assert.ok(backup, "show the recovery folder");
  assert.equal(fs.readFileSync(path.join(cwd, backup, rel), "utf8"), initial);
  assert.equal(fs.existsSync(path.join(cwd, "unexpected")), false);
  assert.deepEqual(JSON.parse(call(true, "workflow", "show", "ticket")).transitions, normalized);
  assert.deepEqual(project(cwd, node).read().design.modules[0].behavior.transitions, normalized);
  assert.match(call(true, "workflow", "check", "ticket", "draft", "review"), /exists in graph/);
  assert.match(call(false, "workflow", "check", "ticket", "draft", "approved"), /absent/);
  const after = tree(cwd);
  assert.match(set(), /no change/i);
  assert.equal(tree(cwd), after, "repeat created no second backup");
});

test("workflow set leaves unrelated source text, permissions and file mode intact", (t) => {
  const { cwd, raw, put, set } = setup(t);
  const file = path.join(cwd, rel);
  const start = prefix + '{\r\n  "transitions": ';
  const rest =
    ',\r\n  "x-api":{"transitions":{},"externalId":9007199254740993,"text":"} , / \\""},\r\n' +
    JSON.stringify(raw).slice(1) +
    ";\r\n";
  put(rel, start + '{"draft":["review","approved"],"review":["approved"]}' + rest);
  fs.chmodSync(file, 0o640);
  set();
  const after = fs.readFileSync(file, "utf8");
  assert.ok(after.startsWith(start) && after.endsWith(rest), "only the transitions object changed");
  assert.deepEqual(JSON.parse(after.slice(start.length, -rest.length)), normalized);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o640);
});

test("workflow set rejects malformed, unknown, duplicate or oversized graphs without backup or partial edits", (t) => {
  const { cwd, put, call } = setup(t);
  for (const input of [
    "{private-fixture",
    "null",
    "[]",
    "{}",
    '{"draft":null}',
    '{"draft":"review"}',
    '{"draft":["private-fixture"]}',
    '{"private-fixture":[]}',
    '{"draft":["approved","approved"]}',
    '{"draft":[],"dr\\u0061ft":["approved"]}',
    '{"draft":[],"__proto__":[]}',
    " ".repeat((1 << 20) + 1),
  ]) {
    put(edgeFile, input);
    const before = tree(cwd);
    assert.match(call(false, "workflow", "set", "ticket", edgeFile), /local graph file|JSON object/);
    assert.equal(tree(cwd), before);
  }
  put(edgeFile, replacement);
  if (process.platform !== "win32") fs.symlinkSync(edgeFile, path.join(cwd, "linked.json"));
  const before = tree(cwd);
  for (const args of [
    ["ticket", "missing.json"],
    ["unknown", edgeFile],
    ["../ticket", edgeFile],
    ["ticket", "src"],
    ["ticket", edgeFile, "--dry-run", "--dry-run"],
    ["ticket", edgeFile, "another"],
    ...(process.platform === "win32" ? [] : [["ticket", "linked.json"]]),
  ])
    call(false, "workflow", "set", ...args);
  assert.equal(tree(cwd), before);
});

test("workflow set refuses policy-owned or ambiguous source without running project code", (t) => {
  const { cwd, put, raw, call } = setup(t);
  const refuse = () => {
    const before = tree(cwd);
    call(false, "workflow", "set", "ticket", edgeFile);
    assert.equal(tree(cwd), before);
    assert.equal(fs.existsSync(path.join(cwd, "unexpected")), false);
  };
  for (const guard of [
    { domain: "iam" },
    { lockPublished: true },
    { managedStatuses: ["approved"] },
    { actions: ["find"] },
    { imports: [] },
    { overrides: {} },
    {
      workflowPolicy: {
        version: 1,
        rules: [{ id: "positive", onWrite: true, condition: { field: "subject", op: "present" } }],
      },
    },
    { transitions: { draft: [], review: [], approved: [] } },
  ]) {
    put(rel, prefix + JSON.stringify({ ...raw, ...guard }) + ";");
    refuse();
  }
  const valid = prefix + JSON.stringify(raw) + ";";
  put(rel, valid.replace('{"name"', '{"transitions":null,"trans\\u0069tions":null,"name"'));
  refuse();
  put(rel, 'module.exports = require("node:fs").writeFileSync("unexpected","private-fixture");');
  refuse();
  put(rel, valid);
  put(
    "src/modules/other/other.spec.js",
    'module.exports = require("node:fs").writeFileSync("unexpected","private-fixture");',
  );
  refuse();
  fs.unlinkSync(path.join(cwd, "src/modules/other/other.spec.js"));
  if (process.platform !== "win32") {
    const file = path.join(cwd, rel),
      alias = path.join(cwd, "other.js");
    fs.linkSync(file, alias);
    refuse();
    fs.unlinkSync(alias);
    fs.renameSync(file, alias);
    fs.symlinkSync(alias, file);
    refuse();
  }
});

test("a stale graph, concurrent edit or second review cannot supersede an approved source revision", async (t) => {
  const { prepare } = require("../commands/workflowSet");
  const { cwd, put } = setup(t);
  const plan = () => prepare(cwd, "ticket", path.join(cwd, edgeFile));
  const stale = async (change) => {
    const old = await plan();
    change();
    const before = tree(cwd);
    assert.throws(() => old.apply(), /changed/i);
    assert.equal(tree(cwd), before);
  };
  await stale(() => put(edgeFile, { draft: ["review"] }));
  await stale(() => put("src/handlers/extension.js", "// locally changed\n"));
  await stale(() => fs.appendFileSync(path.join(cwd, rel), "\n"));
  const reviews = await Promise.all([plan(), plan()]);
  reviews[0].apply();
  const after = tree(cwd);
  assert.throws(() => reviews[1].apply(), /changed/i);
  assert.equal(tree(cwd), after);
});

test("Node workflow set protects active and paused exact delivery triggers", async (t) => {
  const { cwd, put, call, set } = setup(t);
  const contract = {
    ...require("./fixtures/service-links.json").integrations[0],
    source: "support",
    sourceModule: "ticket",
    trigger: "changeStatus",
    transition: ["draft", "approved"],
    mappings: [{ from: "subject", to: "reference", required: true, type: "string", transform: "copy" }],
  };
  const manifest = "integrations/contracts.json";
  for (const enabled of [true, false]) {
    put(manifest, { version: 1, service: "support", integrations: [{ ...contract, enabled }] });
    const before = tree(cwd);
    assert.match(call(false, "workflow", "set", "ticket", edgeFile), /deliveries in Architecture/);
    assert.equal(tree(cwd), before);
  }
  put(manifest, {
    version: 1,
    service: "support",
    integrations: [{ ...contract, transition: ["draft", "review"] }],
  });
  const original = fs.readFileSync(path.join(cwd, manifest));
  set();
  assert.ok(original.equals(fs.readFileSync(path.join(cwd, manifest))));
});

async function reopen(t, runtime, root) {
  const host = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
  const origin = "http://127.0.0.1:" + host.address().port;
  let browser;
  try {
    browser = await require("./browser/fixture-engine.cjs").browserType.launch();
    const page = await browser.newPage({
      viewport: { width: 1440, height: 920 },
      colorScheme: runtime === "go" ? "dark" : "light",
      reducedMotion: "reduce",
    });
    for (const route of ["/review", "/apply"]) {
      const response = await page.request.post(origin + route, { data: {}, headers: { Origin: origin } });
      assert.equal(response.status(), 403, "the project session is required for " + route);
    }
    const errors = [],
      writes = [];
    page.on("pageerror", (error) => errors.push(error.name));
    page.on("request", (req) => {
      if (["/review", "/apply", "/generate"].includes(new URL(req.url()).pathname)) writes.push(true);
    });
    page.setDefaultTimeout(25000);
    const response = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
    assert.equal(response.status(), 200);
    const { session } = await response.json();
    await page.goto(origin + "/?view=workflow&module=claim#project=" + session);
    const edit = (state) => page.getByRole("button", { name: "Edit transitions from " + state, exact: true });
    for (const [i, from] of states.entries()) {
      const width = [1440, 768, 320][i];
      await page.setViewportSize({ width, height: 920 });
      await page.evaluate(
        (scale) => {
          document.documentElement.style.fontSize = scale;
        },
        width === 320 ? "200%" : "100%",
      );
      await edit(from).waitFor();
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, runtime + "-workflow-" + width + ".png"),
        });
      if (i === 1) await edit(from).click();
      else await edit(from).press("Enter");
      const dialog = page.locator("dialog[open]").last();
      for (const target of states.filter((key) => key !== from)) {
        const checkbox = dialog.getByRole("checkbox", { name: target, exact: true });
        assert.equal(await checkbox.isChecked(), normalized[from].includes(target));
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await edit(from).evaluate((el) => el === document.activeElement), true);
      if (i === 0) await page.reload();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    t.diagnostic(
      runtime +
        " browser reopened draft → review → approved, checked each edit dialog and reloaded without a source write",
    );
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    throw Error(
      runtime + " could not reopen the saved status graph in the isolated console (" + error.name + ")",
    );
  } finally {
    await browser?.close();
    host.close();
  }
}

for (const runtime of ["node", "go"]) {
  test(
    runtime + " generated SQLite enforces workflow set after CLI upgrade and GUI reopen",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !go),
      timeout: 420000,
    },
    async (t) => {
      const { generate } = require("./fixtures/workflow-service.cjs");
      const grant = "support:advance";
      const generated = await generate(t, runtime, (mod) => {
        mod.statuses = states;
        mod.fields = [{ name: "subject", type: "string", required: true, array: false, arg: "" }];
        mod.behavior = { permissions: { changeStatus: grant } };
      });
      const { root, workspace, env } = generated;
      const isGo = runtime === "go";
      Object.assign(env, { GOFLAGS: "-p=1", GOMAXPROCS: "1", GOPROXY: "off", GOWORK: "off" });
      const cli = (...args) => generated.run(...args).toString();
      const hook = path.join(
        root,
        isGo ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js",
      );
      fs.appendFileSync(hook, "\n// local workflow extension\n");
      const custom = fs.readFileSync(hook);
      fs.writeFileSync(path.join(root, edgeFile), JSON.stringify(replacement));
      const set = (...extra) => cli("workflow", "set", "claim", edgeFile, ...extra);
      const { revision, design } = workspace.read();
      assert.equal(design.modules[0].behavior.permissions.changeStatus, grant);
      design.modules[0].behavior.transitions = { ...normalized, draft: ["review", "approved"] };
      const pending = await workspace.review(revision, design);
      assert.ok(pending.files.length, "a real source review is pending");
      const spec = isGo ? "internal/modules/claim/claim.spec.json" : "src/modules/claim/claim.spec.js";
      const original = fs.readFileSync(path.join(root, spec));
      assert.match(set("--dry-run"), /would update/i);
      assert.equal(workspace.read().revision, revision);
      const result = set();
      assert.match(result, /updated/i);
      const backup = result.match(/\.kimepop\/\.gui-backups\/[a-f0-9-]+/i)?.[0];
      assert.ok(backup, "identify the recovery folder");
      assert.deepEqual(fs.readFileSync(path.join(root, backup, spec)), original);
      const changed = tree(root);
      assert.match(set(), /no change/i);
      assert.equal(tree(root), changed, "repeating the command adds no backups or edits");
      await assert.rejects(async () => workspace.apply(pending.id), /changed since review/i);
      assert.equal(tree(root), changed, "a stale console review cannot replace the CLI change");
      assert.deepEqual(workspace.read().design.modules[0].behavior.transitions, normalized);
      cli("generate", "claim");
      cli("upgrade", "--allow-dirty");
      assert.deepEqual(fs.readFileSync(path.join(root, backup, spec)), original);
      assert.ok(custom.equals(fs.readFileSync(hook)), "local policy survives generation and upgrade");
      assert.deepEqual(JSON.parse(cli("workflow", "show", "claim")).transitions, normalized);
      const reopened = workspace.read();
      assert.deepEqual(reopened.design.modules[0].behavior.transitions, normalized);
      assert.equal(reopened.design.modules[0].behavior.permissions.changeStatus, grant);
      if (process.env.KP_WORKFLOW_BROWSER === "1") {
        await reopen(t, runtime, root);
        assert.equal(workspace.read().revision, reopened.revision);
      }
      if (isGo) {
        cli("migrate", "create", "initial");
        cli("migrate", "apply");
      } else {
        const migrated = spawnSync(process.execPath, ["src/db.js", "migrate"], {
          cwd: root,
          env,
          stdio: "pipe",
          timeout: 90000,
        });
        assert.equal(migrated.status, 0, "private SQLite migration");
      }
      const stateDir = path.join(path.dirname(root), "server");
      fs.mkdirSync(stateDir);
      const server = require("../gui/operation-runtime").runtime(
        { root, stateDir, env: () => env },
        () => {},
        () => {},
      );
      t.after(() => server.stop());
      const request = async (method, suffix, body, permissions = ["claim:*"]) => {
        const token = require("jsonwebtoken").sign({ userId: "maker", permissions }, env.JWT_SECRET, {
          expiresIn: "2m",
        });
        const response = await fetch(server.origin() + "/api/v1/claims" + suffix, {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(30000),
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: body && JSON.stringify(body),
        });
        return { code: response.status, data: (await response.json()).data };
      };
      await server.start(reopened.design, "test", new AbortController().signal, []);
      const made = await request("POST", "", { subject: "synthetic" });
      assert.equal(made.code, 201);
      const suffix = "/" + made.data.claimId;
      const status = (s, permissions = [grant, "claim:read"]) =>
        request("PATCH", suffix + "/status", { status: s, reason: "test" }, permissions);
      const read = async () => {
        const result = await request("GET", suffix);
        assert.equal(result.code, 200);
        return result.data;
      };
      const initial = await read();
      assert.equal(initial.status, "draft");
      assert.equal((await status("review", ["claim:read"])).code, 403);
      assert.equal((await status("review", ["claim:read", "claim:changeStatus"])).code, 403);
      assert.equal((await status("approved")).code, 422);
      assert.equal((await read()).version, initial.version);
      assert.equal((await status("review")).code, 200);
      assert.equal((await status("approved")).code, 200);
      const final = await read();
      assert.equal(final.status, "approved");
      assert.equal(final.version, initial.version + 2);
      assert.equal((await status("draft")).code, 422);
      assert.equal((await read()).version, final.version);
      t.diagnostic(
        runtime +
          " stale console save refused. Custom grant retained. Read-only and default status grants both denied. Only two legal moves committed.",
      );
    },
  );
}

test("a byte-identical replacement belongs to a different workspace or source file", async (t) => {
  const { prepare } = require("../commands/workflowSet");
  const { cwd } = setup(t);
  const target = path.join(cwd, rel);
  const plan = () => prepare(cwd, "ticket", path.join(cwd, edgeFile));
  const original = await plan();
  const before = tree(cwd);
  fs.copyFileSync(target, target + ".next");
  fs.renameSync(target + ".next", target);
  assert.equal(tree(cwd), before);
  assert.throws(() => original.apply(), /changed/i);
  assert.equal(tree(cwd), before);
  const second = await plan();
  const old = cwd + "-old";
  fs.renameSync(cwd, old);
  t.after(() => fs.rmSync(old, { recursive: true, force: true }));
  fs.cpSync(old, cwd, { recursive: true });
  assert.equal(tree(cwd), before);
  assert.throws(() => second.apply(), /changed/i);
  assert.equal(tree(cwd), before);
  assert.equal(tree(old), before);
});

test("a nested module's transition edit keeps its parent and same-leaf sibling untouched", (t) => {
  const { cwd, put, call } = setup(t);
  const spec = (name, fields) => prefix + JSON.stringify({ name, fields, statuses: states }) + ";";
  put("src/modules/job/job.spec.js", spec("job", { label: "string" }));
  for (const parent of ["ticket", "job"])
    put(
      "src/modules/" + parent + "/line/line.spec.js",
      spec("line", { [parent]: { type: "string", required: true, parent: true }, code: "string" }),
    );
  const snapshot = () =>
    ["ticket/ticket", "job/job", "job/line/line"].map((name) =>
      fs.readFileSync(path.join(cwd, "src/modules", name + ".spec.js"), "utf8"),
    );
  const before = snapshot();
  call(true, "workflow", "set", "ticket/line", edgeFile);
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(JSON.parse(call(true, "workflow", "show", "ticket/line")).transitions, normalized);
  assert.equal(JSON.parse(call(true, "workflow", "show", "job/line")).transitions, null);
});

for (const race of [false, true])
  test(
    race
      ? "failed publication preserves an intervening editor's version and the original backup"
      : "failed publication restores the previous spec and preserves the exact rollback copy",
    async (t) => {
      const { cwd, raw } = setup(t);
      const file = path.join(cwd, rel);
      const previous = fs.readFileSync(file, "utf8");
      const other = prefix + JSON.stringify({ ...raw, description: "Manual edit" }) + ";\n";
      const { prepare } = require("../commands/workflowSet");
      const review = await prepare(cwd, "ticket", path.join(cwd, edgeFile));
      const publish = fs.linkSync;
      let attempts = 0;
      // Inject a failure at the publication boundary, after the durable backup
      // and immediately after the writer has compared and removed the old file.
      t.mock.method(fs, "linkSync", (source, destination) => {
        if (destination === file) {
          attempts++;
          assert.equal(fs.existsSync(file), false);
          if (race) fs.writeFileSync(file, other, { flag: "wx" });
          else throw Object.assign(Error("private-fixture"), { code: "EIO" });
        }
        return publish(source, destination);
      });
      let backup;
      assert.throws(
        () => review.apply(),
        (error) => {
          assert.doesNotMatch(error.message, /private-fixture/);
          backup = error.message.match(/\.kimepop\/\.gui-backups\/[a-f0-9-]+/i)?.[0];
          return !!backup;
        },
      );
      assert.equal(attempts, 1);
      assert.equal(fs.readFileSync(file, "utf8"), race ? other : previous);
      assert.equal(fs.readFileSync(path.join(cwd, backup, rel), "utf8"), previous);
      assert.ok(!fs.readdirSync(path.join(cwd, backup)).some((entry) => entry.startsWith(".pending-")));
      assert.equal(project(cwd, node).read().design.modules[0].behavior?.transitions, undefined);
    },
  );
