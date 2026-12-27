const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const settings = require("../gui/settings");

function fixture(t, runtime) {
  const original = process.env;
  process.env = { ...original };
  delete process.env.KIMEPOP_TRAFFIC_POLICY;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-limit-settings-"));
  t.after(() => {
    process.env = original;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const files =
    runtime === "node"
      ? ["src/core/builders/buildMakeRoutes.js", "src/core/db/requestLimits.js"]
      : ["internal/core/traffic.go"];
  for (const name of files) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.copyFileSync(path.join(__dirname, "..", name.replace(/^src\//, "templates/")), path.join(root, name));
  }
  const design = { name: "new-api", runtime, modules: [], database: "sqlite", nodeDatabase: "sqlite" };
  const open = () => settings({ root, stateDir: root, read: () => ({ design }) });
  const view = () => open().handle({ action: "read" });
  const apply = (requestLimits, revision = view().revision, params = {}) =>
    open().handle({ action: "update", confirmed: true, values: {}, revision, requestLimits, ...params });
  return { root, open, view, apply, marker: path.join(root, files[0]) };
}

for (const runtime of ["node", "go"]) {
  test(
    runtime + " request limits persist only after confirmation and cannot silently replace operator policy",
    (t) => {
      const { open, view, apply, root } = fixture(t, runtime);
      assert.deepEqual(view().requestLimits, { source: "available", limits: {} });
      const previous = view().revision;
      const limits = { perUser: 25, perEndpoint: 50 };
      assert.throws(() => apply(limits, previous, { confirmed: false }), /Confirm/);
      assert.throws(() => apply({}, previous, { values: { KIMEPOP_TRAFFIC_POLICY: "{}" } }), /setting/);
      for (const bad of [
        null,
        [],
        "",
        { other: 1 },
        { perUser: -1 },
        { perUser: "1" },
        { perUser: 1.5 },
        { perEndpoint: 2 ** 30 + 1 },
        { perTenant: 0 },
      ]) {
        assert.throws(() => apply(bad), /request limit/i);
        assert.equal(previous, view().revision);
      }
      apply(limits);
      assert.deepEqual(view().requestLimits, { source: "local", limits });
      assert.deepEqual(JSON.parse(open().env().KIMEPOP_TRAFFIC_POLICY), limits);
      assert.throws(() => apply({}, previous), /reload/i);
      fs.writeFileSync(
        path.join(root, ".env"),
        'KIMEPOP_TRAFFIC_POLICY=\'{"perUser":1,"extra":"private-value"}\'\n',
      );
      assert.equal(view().requestLimits.source, "conflict");
      assert.doesNotMatch(JSON.stringify(view()), /private-value/);
      assert.throws(() => open().env(), /request limit/i);
      assert.throws(() => apply({ perTenant: 1 }), /request limit/i);
      apply({});
      assert.equal(view().requestLimits.source, "external");
      assert.equal(JSON.parse(open().env().KIMEPOP_TRAFFIC_POLICY).perUser, 1);
      assert.throws(() => apply({ perTenant: 3 }), /request limit/i);
      fs.unlinkSync(path.join(root, ".env"));
      assert.equal(view().requestLimits.source, "available");
      assert.equal(open().env().KIMEPOP_TRAFFIC_POLICY, undefined);
    },
  );

  test(runtime + " a legacy runtime cannot claim enforcement or accept new request limits", (t) => {
    const { open, view, apply, marker } = fixture(t, runtime);
    apply({ perTenant: 5 });
    fs.writeFileSync(marker, "// legacy runtime\n");
    assert.equal(view().requestLimits.source, "upgrade");
    assert.throws(() => open().env(), /upgrade/i);
    assert.throws(() => apply({ perUser: 20 }), /upgrade/i);
    apply({});
    assert.equal(open().env().KIMEPOP_TRAFFIC_POLICY, undefined);
  });
}
