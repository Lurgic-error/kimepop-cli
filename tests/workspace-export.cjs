const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { unzipSync } = require("fflate");
const setup = require("./workspace-fixture.cjs");

async function privateExport(t, runtime = "node", iam) {
  const previous = process.env.KIMEPOP_GUI_HOME;
  const storage = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-export-evidence-"));
  process.env.KIMEPOP_GUI_HOME = storage;
  t.after(() => {
    if (previous === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = previous;
    fs.rmSync(storage, { recursive: true, force: true });
  });
  const { root, read, request, pick, post } = await setup(t, runtime, iam);
  const member = path.join(root, "services", "catalog");
  const requestRun = (verb, data) => request("/service", { action: "operations", verb, ...data });
  async function prepare() {
    const { revision, services } = await read();
    const selection = services.map((service) => service.name);
    const review = await requestRun("plan", { task: "export", revision, selection, environment: "development" });
    const { id } = await requestRun("commit", { id: review.id, revision, selection, confirmed: true });
    for (let i = 0; i < 200; i++) {
      const receipt = await requestRun("status", { id });
      if (receipt.state !== "Running") return receipt;
      await delay(50);
    }
    assert.fail("Export did not settle");
  }
  const download = async (id) => post("/service", { action: "operations", verb: "download", id }, await pick());
  return { root, member, prepare, requestRun, download };
}

test("workspace export scrubs environment and authentication examples from actual ZIP bytes", async (t) => {
  const { root, member, prepare, download } = await privateExport(t);
  const marker = "private-export-synthetic-marker";
  const examples = [
    "export JWT_SECRET=" + marker,
    "JWT_REFRESH_SECRET: " + marker,
    'KIMEPOP_FIELD_KEY="' + marker + '"',
    'ENCRYPTION_KEY: "' + marker + '"',
    'Authorization: Bearer ' + marker,
    'curl -H "Authorization: Basic ' + marker + '"',
    'apiKey: ' + marker,
    "accessToken='" + marker + "'",
    "DB_PASSWORD=" + marker,
    'client_secret: ' + marker,
    'https://operator:' + marker + '@example.invalid/endpoint',
  ];
  const text = "Setup instructions\n" + examples.join("\n") + "\nRegular project usage\n";
  const original = path.join(member, "operator.md");
  fs.writeFileSync(original, text);
  fs.appendFileSync(path.join(root, "README.md"), text);
  const receipt = await prepare();
  assert.equal(receipt.state, "Passed");
  const result = await download(receipt.id);
  assert.equal(result.status, 200);
  const files = unzipSync(new Uint8Array(await result.arrayBuffer()));
  for (const name of ["catalog/README.md", "catalog/services/catalog/operator.md"]) {
    const content = Buffer.from(files[name]).toString();
    assert.equal(content.includes(marker), false, name);
    assert.ok(content.includes("Setup instructions") && content.includes("Regular project usage"));
    assert.ok((content.match(/\[redacted\]/g) || []).length >= examples.length);
  }
  assert.ok(!Object.values(files).some((data) => Buffer.from(data).includes(marker)));
  assert.equal(fs.readFileSync(original, "utf8"), text);
});

test("configuration secrets prevent workspace ZIP creation without altering source or reporting values", async (t) => {
  const { member, prepare, download } = await privateExport(t);
  const marker = "private-export-synthetic-marker";
  for (const [name, body] of [
    ["settings.yaml", "credentials:\n  password: " + marker],
    ["local.sh", "export KIMEPOP_FIELD_KEY=" + marker],
    ["config.json", JSON.stringify({ config: { jwtRefreshSecret: marker } })],
    ["local.js", 'const clientSecret = "' + marker + '";'],
    ["local.go", 'const signingKey = "' + marker + '"'],
    ["fallback.yml", "JWT_SECRET: ${JWT_SECRET:-" + marker + "}"],
    ["headers.yml", "PGPASSWORD: " + marker],
    ["comment.js", '/* password: "' + marker + '" */'],
    ["session.txt", "Authorization: Bearer " + marker],
    ["database.ini", "token=" + marker],
  ]) {
    const file = path.join(member, name);
    fs.writeFileSync(file, body);
    const result = await prepare();
    assert.equal(result.state, "Failed", name);
    assert.equal(result.artifact, undefined);
    const reply = await download(result.id);
    assert.equal(reply.status, 422);
    assert.ok(!JSON.stringify(result).includes(marker));
    assert.ok(!(await reply.text()).includes(marker));
    assert.equal(fs.readFileSync(file, "utf8"), body);
    fs.unlinkSync(file);
  }
  // Environment reads are code, not literal credentials.
  fs.writeFileSync(path.join(member, "config.js"), 'const signingKey = process.env.JWT_SECRET;\n');
  fs.writeFileSync(path.join(member, "deploy.yml"), 'JWT_SECRET: ${JWT_SECRET}\nPGPASSWORD: ${POSTGRES_PASSWORD:?Set the database password}\n');
  assert.equal((await prepare()).state, "Passed");
});

for (const runtime of ["node", "go"]) test(runtime + " workspace keeps stock IAM validators and schema metadata", {
  skip: runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
}, async (t) => {
  const { root, prepare, download } = await privateExport(t, runtime, "standalone");
  const original = await prepare();
  assert.equal(original.state, "Passed");
  const filename = "services/identity/" + (runtime === "node"
    ? "src/modules/users/tests/_generated/validators.test.js" : "internal/modules/openapi.json");
  const local = path.join(root, filename);
  const downloaded = await download(original.id);
  assert.equal(downloaded.status, 200);
  const files = unzipSync(new Uint8Array(await downloaded.arrayBuffer()));
  assert.ok(Buffer.from(files["catalog/" + filename]).equals(fs.readFileSync(local)));
  const marker = "private-export-synthetic-marker";
  if (runtime === "node")
    fs.appendFileSync(local, '\nconst password = "' + marker + '";\n');
  else
    fs.writeFileSync(local, JSON.stringify({ ...JSON.parse(fs.readFileSync(local)), password: marker }));
  const modified = await prepare();
  assert.equal(modified.state, "Failed");
  assert.equal((await download(modified.id)).status, 422);
});

test("a workspace receipt from an older privacy policy can be dismissed but never downloaded", async (t) => {
  const { root, prepare, requestRun, download } = await privateExport(t);
  const saved = await prepare();
  assert.equal(saved.state, "Passed");
  const real = fs.realpathSync(root);
  const stat = fs.lstatSync(real, { bigint: true });
  const digest = require("../gui/settings").digest([real, String(stat.dev), String(stat.ino)]);
  const receipt = path.join(process.env.KIMEPOP_GUI_HOME, "workspace-" + digest, saved.id + ".json");
  const archived = JSON.parse(fs.readFileSync(receipt));
  delete archived.artifact.privacyVersion;
  fs.writeFileSync(receipt, JSON.stringify(archived));
  const { id } = saved;
  assert.equal((await download(id)).status, 422);
  const result = await requestRun("status", { id });
  assert.equal(result.state, "Passed");
  assert.equal(result.requiresNewExport, true);
  assert.equal((await requestRun("dismiss", { id, confirmed: true })).dismissed, true);
  assert.equal(fs.existsSync(receipt.replace(/\.json$/, ".zip")), false);
  const fresh = await prepare();
  assert.equal((await download(fresh.id)).status, 200);
});

for (const runtime of ["node", "go"])
  test(
    runtime +
      " exports an exact workspace snapshot without local credentials, supports recovery, cancellation and dismissal",
    {
      skip: runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
      timeout: 180000,
    },
    async (t) => {
      // ZIP extraction and source inspection block this test's shared host and
      // client loop longer than HTTP keep-alive on busy machines.
      const { root, read, request, post, pick } = await setup(t, runtime, undefined, { closeConnections: true });
      const dir = path.join(root, "services", "catalog");
      const required = fs
        .readdirSync(root, { recursive: true })
        .filter((rel) => fs.statSync(path.join(root, rel)).isFile());
      const sentinel = "synthetic-private-export-marker";
      fs.writeFileSync(path.join(dir, ".env"), "API_KEY=" + sentinel + "\n", { mode: 0o600 });
      fs.writeFileSync(path.join(dir, ".npmrc"), "_authToken=" + sentinel + "\n", { mode: 0o600 });
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ client_secret: sentinel }));
      fs.writeFileSync(path.join(dir, "secret.key"), sentinel);
      fs.writeFileSync(path.join(dir, "private.sqlite"), sentinel);
      fs.writeFileSync(path.join(dir, "notes.md"), "Authored instructions\n");
      fs.writeFileSync(path.join(dir, "operator.md"), 'A local example\nAPI_KEY="' + sentinel + '"\n');
      const snap = await read();
      const selection = snap.services.map((s) => s.name);
      const ask = (verb, body = {}, code = 200, session) =>
        request("/service", { action: "operations", verb, ...body }, code, session);
      const prepare = (options = {}, code = 200) =>
        ask(
          "plan",
          { revision: snap.revision, task: "export", environment: "development", selection, ...options },
          code,
        );
      const confirm = (plan, code = 200) =>
        ask("commit", { revision: plan.revision, id: plan.id, selection, confirmed: true }, code);
      const download = (id, session) =>
        post("/service", { action: "operations", verb: "download", id }, session);
      async function result(id) {
        for (let i = 0; i < 500; i++) {
          const receipt = await ask("status", { id });
          if (receipt.state !== "Running") return receipt;
          await delay(75);
        }
        assert.fail("Workspace export did not settle.");
      }
      await prepare({ selection: selection.slice(1) }, 422);
      await prepare({ includeSecrets: true }, 422);
      const outdated = await prepare();
      const readme = path.join(root, "README.md");
      const original = fs.readFileSync(readme);
      fs.appendFileSync(readme, "\nRevised instructions\n");
      await confirm(outdated, 422);
      fs.writeFileSync(readme, original);
      const plan = await prepare();
      assert.equal(plan.task, "export");
      assert.equal((await download(plan.id, await pick())).status, 422);
      await confirm(plan);
      const complete = await result(plan.id);
      assert.equal(complete.state, "Passed");
      const other = await pick();
      const reply = await download(plan.id, other);
      assert.equal(reply.status, 200);
      assert.equal(reply.headers.get("content-type"), "application/zip");
      const body = Buffer.from(await reply.arrayBuffer());
      assert.equal(createHash("sha256").update(body).digest("hex"), complete.artifact.sha256);
      assert.equal(body.length, complete.artifact.bytes);
      const files = unzipSync(body);
      assert.deepEqual(
        required.filter((name) => !Object.hasOwn(files, "catalog/" + name.split(path.sep).join("/"))),
        [],
      );
      const reopened = path.join(path.dirname(root), "reopened");
      for (const [name, bytes] of Object.entries(files)) {
        assert.ok(name.startsWith("catalog/") && !name.includes("..") && !name.includes("\\"));
        const file = path.join(reopened, name);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
      }
      const imported = require("../gui/service-workspace")(path.join(reopened, "catalog"));
      assert.deepEqual(imported.read().services, snap.services);
      for (const summary of snap.services) {
        const dir = imported.service({ revision: imported.read().revision, name: summary.name });
        const source = require("../gui/project").describeSource(dir);
        assert.equal(source.design.runtime, summary.runtime);
        assert.deepEqual(
          source.design.modules.map((m) => m.name),
          summary.owns,
        );
      }
      assert.deepEqual(
        JSON.parse(Buffer.from(files["catalog/services.json"])),
        JSON.parse(fs.readFileSync(path.join(root, "services.json"))),
      );
      assert.deepEqual(Buffer.from(files["catalog/README.md"]), original);
      assert.equal(
        Buffer.from(files["catalog/services/catalog/notes.md"]).toString(),
        "Authored instructions\n",
      );
      assert.match(
        Buffer.from(files["catalog/services/catalog/operator.md"]).toString(),
        /A local example\n.*\[redacted\]/,
      );
      for (const name of selection) assert.ok(files["catalog/services/" + name + "/.kimepop/state.json"]);
      assert.ok(!Object.values(files).some((bytes) => Buffer.from(bytes).includes(sentinel)));
      assert.ok(
        !Object.keys(files).some((f) => /(?:\/\.npmrc|\/\.env|credentials\.json|\.key|\.sqlite)$/.test(f)),
      );
      const { session } = await request("/service", { revision: snap.revision, name: "catalog" });
      assert.equal((await download(plan.id, session)).status, 403);
      await ask("dismiss", { id: plan.id, confirmed: false }, 422);
      await ask("dismiss", { id: plan.id, confirmed: true });
      assert.equal((await download(plan.id, other)).status, 422);
      assert.equal((await ask("status", { id: plan.id })).state, "Passed");
      const next = await prepare();
      await confirm(next);
      await ask("cancel", { id: next.id, confirmed: true });
      assert.equal((await result(next.id)).state, "Cancelled");
      assert.equal((await download(next.id, other)).status, 422);
      fs.writeFileSync(path.join(dir, "notes.md"), "-----BEGIN PRIVATE KEY-----\n" + sentinel);
      const revised = await prepare({ revision: (await read()).revision });
      await confirm(revised);
      const refused = await result(revised.id);
      assert.equal(refused.state, "Failed");
      assert.equal((await download(revised.id, other)).status, 422);
      assert.ok(!JSON.stringify(refused).includes(sentinel));
    },
  );
