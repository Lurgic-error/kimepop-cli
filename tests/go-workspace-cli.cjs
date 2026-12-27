const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const fixture = require("./fixtures/go-workspace.cjs");
const setup = { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 120000 };

test("External owner metadata never becomes a managed database in a workspace preview", setup, (t) => {
  const { manifest, output, definition, save, hidden, run, publicOnly } = fixture(t);
  const external = { ...definition.services[2], database: hidden };
  save(manifest, { services: [definition.services[0], external] });
  const text = run([manifest, output, "--dry-run", "--json"]);
  publicOnly(text);
  const plan = JSON.parse(text);
  assert.equal(plan.services.find((s) => s.name === "carrier").database, "");
  assert.equal(plan.services.find((s) => s.name === "stock").database, "sqlite");
  assert.ok(!fs.existsSync(output));
});

test("Go manifest create and sync bind the reviewed output, even for an additive update", setup, (t) => {
  const { output, manifest, definition, save, run, publicOnly } = fixture(t);
  function plan(args, operation) {
    const raw = run([...args, "--dry-run", "--json"]);
    publicOnly(raw);
    const plan = JSON.parse(raw);
    assert.equal(plan.operation, operation);
    assert.match(plan.approval, /^[0-9a-f]{64}$/);
    return plan;
  }
  const create = [manifest, output];
  const first = plan(create, "create");
  assert.deepEqual(
    first.services.map((s) => [s.name, s.runtime, s.modules]),
    [
      ["billing", "go", 0],
      ["carrier", "external", 0],
      ["stock", "go", 1],
    ],
  );
  assert.ok(first.files.some((item) => item.name === "go.work" && item.change === "add"));
  assert.equal(fs.existsSync(output), false);
  assert.match(run([...create, "--dry-run"]), /3 services, 2 Go/);
  run([...create, "--json"], false);
  run([...create, "--approve", ""], false);
  run([...create, "--approve", first.approval, "--approve", first.approval], false);
  run([...create, "--json", "--dry-run", "--dry-run=false"], false);
  run([manifest, output + "-other", "--approve", first.approval], false);
  save(manifest, { services: definition.services.slice(0, 2) });
  run([...create, "--approve", first.approval], false);
  assert.equal(fs.existsSync(output), false);
  save(manifest, definition);
  run([...create, "--approve", first.approval]);
  const release = () => fs.readFileSync(path.join(output, "release.json"));
  const before = release();
  const sync = ["sync", manifest, output];
  const initial = plan(sync, "sync");
  assert.equal(initial.files.length, 0);
  save(manifest, { services: [...definition.services, { name: "shipments", runtime: "external" }] });
  const proposal = plan(sync, "sync");
  assert.equal(proposal.risky, false);
  assert.deepEqual(proposal.added, ["shipments"]);
  assert.ok(proposal.files.some((item) => item.name === "services/shipments/service.json"));
  run([...sync, "--approve", initial.approval], false);
  const authored = path.join(output, "notes.md");
  fs.writeFileSync(authored, "Authored locally.");
  run([...sync, "--approve", proposal.approval], false);
  assert.deepEqual(release(), before);
  const fresh = plan(sync, "sync");
  assert.notEqual(fresh.approval, proposal.approval);
  const success = run([...sync, "--approve", fresh.approval]);
  assert.match(success, /previous tree /);
  const previous = success.trim().split("previous tree ").at(-1);
  assert.deepEqual(fs.readFileSync(path.join(previous, "release.json")), before);
  assert.equal(fs.readFileSync(authored, "utf8"), "Authored locally.");
  assert.notDeepEqual(release(), before);
  save(manifest, definition);
  const removal = plan(sync, "sync");
  assert.equal(removal.risky, true);
  assert.deepEqual(removal.removed, ["shipments"]);
  assert.ok(run([...sync, "--dry-run"]).includes("review required --approve " + removal.approval));
  run(sync, false);
  run([...sync, "--approve", removal.approval]);
});

test("Go manifest startup preview identifies only selected services without settings values", setup, (t) => {
  const { output, manifest, envDir, hidden, save, run, publicOnly } = fixture(t);
  run([manifest, output]);
  save(path.join(envDir, "stock.json"), { PORT: "48765", DATABASE_URL: hidden, JWT_AUDIENCE: hidden });
  const args = ["up", output, "--env-dir", envDir, "--services", "stock", "--dry-run"];
  assert.match(run(args), /^local service stock 48765/);
  const out = run([...args, "--json"]);
  publicOnly(out);
  assert.deepEqual(JSON.parse(out), { state: "review", services: [{ name: "stock", port: 48765 }] });
  run(["up", output, "--env-dir", envDir, "--services", "carrier", "--dry-run", "--json"], false);
  run(["up", output, "--env-dir", envDir, "--services", "stock,stock", "--dry-run", "--json"], false);
});
