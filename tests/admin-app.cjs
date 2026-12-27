const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sample } = require("./fixtures/workflow-service.cjs");

const setup = require("./fixtures/admin-app.cjs");
for (const runtime of ["go", "node"]) {
  test(
    runtime + " administration emits only scoped public inputs and preserves existing bundles",
    async (t) => {
      const design = await sample(runtime);
      setup(design.modules[0]);
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-admin-"));
      t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
      const input = path.join(temp, "design.json"),
        output = path.join(temp, "app");
      const build = () => {
        fs.writeFileSync(input, JSON.stringify(design));
        return require("../commands/adminApp").generateAdmin(input, output);
      };
      await build();
      const read = (name) => fs.readFileSync(path.join(output, name), "utf8");
      assert.doesNotMatch(read("admin.json"), /accessToken/);
      const [m] = JSON.parse(read("admin.json")).modules;
      assert.equal(m.path, "/api/v1/claims");
      assert.equal(m.key, "claimId");
      assert.deepEqual(
        m.fields.map((f) => f.name),
        ["title", "quantity", "evidence", "verified"],
      );
      assert.equal(m.create, true);
      assert.equal(m.update, true);
      assert.match(read("index.html"), /admin.mjs/);
      fs.writeFileSync(path.join(output, "admin.css"), "/* local theme */");
      await assert.rejects(build(), /exist/);
      assert.equal(read("admin.css"), "/* local theme */");
      fs.rmSync(output, { recursive: true });
      design.modules[0].behavior = { actions: ["find", "list"], bulk: false };
      await build();
      const [limited] = JSON.parse(read("admin.json")).modules;
      assert.equal(limited.create, false);
      assert.equal(limited.update, false);
      fs.rmSync(output, { recursive: true });
      design.modules[0].behavior = { actions: [], bulk: false };
      await assert.rejects(build(), /list/i);
      assert.ok(!fs.existsSync(output));
    },
  );
}

test("layout overrides cannot invent inputs, hide required fields or override grants", async () => {
  const { layout, settingsFor } = await import("../templates/admin/layout.mjs");
  const sample = {
    fields: [
      { name: "title", type: "string", required: true, writable: false },
      { name: "accepted", type: "boolean" },
    ],
  };
  const fields = layout(sample);
  const attempt = { ...settingsFor(fields)[0], writable: true };
  assert.equal(layout(sample, [attempt, settingsFor(fields)[1]])[0].writable, false);
  for (const invalid of [
    { name: "private" },
    { name: "accepted" },
    { when: "accepted=true" },
    { label: "Accepted" },
    { label: "" },
    { component: "file" },
  ])
    assert.throws(() => layout(sample, [{ ...attempt, ...invalid }, settingsFor(fields)[1]]));
  assert.throws(() =>
    layout(
      sample,
      settingsFor(fields).map((f) => ({ ...f, column: false })),
    ),
  );
});

test("unsupported mandatory inputs block creation and a second service cannot borrow a register", async () => {
  const { adminManifest } = require("../commands/adminApp");
  const design = await sample("go");
  const [mod] = design.modules;
  setup(mod);
  mod.fields.at(-1).required = true;
  const read = () => adminManifest(JSON.stringify(design));
  assert.equal((await read()).modules[0].create, false);
  mod.behavior.basePath = "filings";
  assert.equal((await read()).modules[0].path, "/api/v1/filings");
  design.modules.push({ ...structuredClone(mod), service: "other" });
  await assert.rejects(read());
});

test("localized labels preserve authored values and exact currency digits across regional settings", async () => {
  const { configureLocale, t, formatValue } = await import("../templates/admin/i18n.mjs");
  const messages = require("../templates/admin/messages.json");
  const settings = require("../templates/admin/regional.json");
  configureLocale("sw", settings, messages);
  assert.equal(t("Save"), "Hifadhi");
  assert.equal(t("Open {id}", { id: "Save" }), "Fungua Save");
  assert.equal(formatValue({ type: "string" }, "Save"), "Save");
  assert.equal(
    formatValue({ type: "decimal" }, "12345678901234567890.0050", "TZS"),
    "TZS 12,345,678,901,234,567,890.0050",
  );
  assert.equal(formatValue({ type: "number" }, 0), "0");
  assert.equal(formatValue({ type: "integer" }, 1000000), "1,000,000");
  assert.match(formatValue({ type: "timestamp" }, "2026-05-02T22:30:00Z"), /03\/05\/2026/);
  assert.match(formatValue({ type: "dateOnly" }, "2026-05-02"), /02\/05\/2026/);
  assert.throws(() =>
    configureLocale("sw", { ...settings, sw: { locale: "sw-TZ", timeZone: "Unknown/Zone" } }, messages),
  );
  assert.throws(() => configureLocale("xx", settings, messages));
  assert.throws(() => configureLocale("sw", settings, { sw: { "Open {id}": "Fungua {name}" } }));
  configureLocale("en", settings, messages);
  assert.equal(t("Save"), "Save");
  assert.match(formatValue({ type: "timestamp" }, "2026-05-02T22:30:00Z"), /05\/02\/2026/);
});

test("translated labels, step boundaries and registered components round-trip without changing the schema", async () => {
  const { layout, settingsFor } = await import("../templates/admin/layout.mjs");
  const { configureLocale } = await import("../templates/admin/i18n.mjs");
  const messages = require("../templates/admin/messages.json");
  const settings = require("../templates/admin/regional.json");
  const sample = {
    fields: [
      { name: "title", type: "string", required: true },
      { name: "verified", type: "boolean" },
      { name: "notes", type: "string" },
    ],
  };
  const draft = settingsFor(layout(sample));
  draft[0].sw = "Kichwa";
  draft[2].breakBefore = true;
  draft[2].when = "verified=true";
  draft[2].component = "Counted paragraph";
  configureLocale("sw", settings, messages);
  const fields = layout(sample, draft);
  assert.equal(fields[0].label, "Kichwa");
  assert.equal(fields[2].step, 2);
  assert.deepEqual(settingsFor(fields), draft);
  for (const [index, patch] of [
    [1, { sw: "Kichwa" }],
    [0, { breakBefore: true }],
    [2, { breakBefore: "yes" }],
    [2, { component: "evil" }],
    [1, { component: "Counted paragraph" }],
    [0, { sw: "x".repeat(81) }],
  ])
    assert.throws(() =>
      layout(
        sample,
        draft.map((f, i) => (i === index ? { ...f, ...patch } : f)),
      ),
    );
  configureLocale("en", settings, messages);
  assert.equal(layout(sample, draft)[0].label, "Title");
  const reordered = [draft[0], { ...draft[2], breakBefore: false }, { ...draft[1], breakBefore: true }];
  assert.throws(() => layout(sample, reordered));
});

for (const runtime of ["go", "node"])
  test(runtime + " managed files require an explicit design flag", async () => {
    const design = await sample(runtime);
    setup(design.modules[0]);
    const read = async () =>
      (await require("../commands/adminApp").adminManifest(JSON.stringify(design))).modules[0];
    assert.ok(!(await read()).files);
    design.modules[0].behavior.files = true;
    assert.equal((await read()).files, true);
  });

test("all literal labels in the generated interface have Kiswahili catalogue entries", () => {
  const dir = path.resolve(__dirname, "../templates/admin");
  const labels = new Set(["Select this page", "Edit selected"]);
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".mjs"))) {
    for (const [, key] of fs.readFileSync(path.join(dir, name), "utf8").matchAll(/\bt\(\s*"([^"]+)"/g))
      labels.add(key);
  }
  const words = require("../templates/admin/messages.json").sw;
  assert.deepEqual(
    [...labels].filter((k) => !words[k]),
    [],
  );
});

test("register titles and enum display names remain separate from route keys and wire values", async () => {
  const { localizeRegisters, formatValue } = await import("../templates/admin/i18n.mjs");
  const registers = [{ name: "claims", fields: [{ name: "kind", type: "enum", values: ["cash", "card"] }] }];
  const profile = { titles: { claims: "Madai" }, options: { "claims.kind": { cash: "Taslimu" } } };
  const [m] = localizeRegisters(registers, profile);
  assert.equal(m.title, "Madai");
  assert.equal(formatValue(m.fields[0], "cash"), "Taslimu");
  assert.equal(formatValue(m.fields[0], "card"), "card");
  assert.equal(m.name, "claims");
  assert.equal(formatValue(registers[0].fields[0], "cash"), "cash");
  assert.deepEqual(m.fields[0].values, ["cash", "card"]);
  for (const invalid of [
    { titles: { wrong: "A" } },
    { options: { "claims.kind": { bad: "A" } } },
    { options: { "claims.kind": { card: "cash" } } },
    { titles: { claims: 1 } },
  ])
    assert.throws(() => localizeRegisters(registers, invalid));
});

for (const runtime of ["go", "node"])
  test(runtime + " disable selection when bulk actions are explicitly off", async () => {
    const design = await sample(runtime);
    setup(design.modules[0]);
    design.modules[0].behavior.bulk = false;
    const [module] = (await require("../commands/adminApp").adminManifest(JSON.stringify(design))).modules;
    assert.equal(module.batch, false);
  });

for (const runtime of ["go", "node"])
  test(
    runtime + " a register profile can narrow public fields and actions without granting access",
    async () => {
      const { adminManifest, generateAdmin } = require("../commands/adminApp");
      const design = await sample(runtime);
      const [mod] = design.modules;
      setup(mod);
      mod.behavior.files = true;
      design.modules.push(
        { ...structuredClone(mod), name: "ticket" },
        { ...structuredClone(mod), name: "invoice" },
      );
      const profile = {
        version: 1,
        registers: [
          { name: "tickets", fields: ["title"], actions: ["list"] },
          {
            name: "claims",
            fields: ["quantity", "title"],
            actions: ["list", "find", "query", "listFiles", "downloadFile", "update"],
            updateFields: ["quantity"],
          },
        ],
      };
      const read = (options = profile) => adminManifest(JSON.stringify(design), options);
      const reduced = await read();
      assert.deepEqual(
        reduced.modules.map((m) => m.name),
        ["tickets", "claims"],
      );
      assert.doesNotMatch(JSON.stringify(reduced), /invoice|accessToken|evidence|verified/);
      const [ticket, claim] = reduced.modules;
      assert.deepEqual(
        claim.fields.map((f) => [f.name, f.writable]),
        [
          ["quantity", true],
          ["title", false],
        ],
      );
      assert.ok(claim.find && claim.query && claim.update && claim.files && claim.downloadFile);
      for (const op of ["batch", "design", "create", "uploadFile"]) assert.equal(claim[op], false);
      for (const op of [
        "batch",
        "query",
        "design",
        "create",
        "update",
        "find",
        "files",
        "downloadFile",
        "uploadFile",
      ])
        assert.equal(ticket[op], false);
      const allowed = profile.registers[1];
      for (const patch of [
        { name: "missing" },
        { path: "/elsewhere" },
        { fields: [] },
        { fields: ["accessToken"] },
        { fields: ["title", "title"] },
        { actions: [] },
        { actions: ["list", "list"] },
        { actions: ["list", "admin"] },
        { actions: ["list", "update"] },
        { actions: ["list", "find", "batch"] },
        { actions: ["list", "find", "uploadFile"] },
        { actions: ["list", "find", "create"], fields: ["quantity"] },
        { updateFields: ["evidence"] },
        { updateFields: ["title", "title"] },
      ])
        await assert.rejects(
          read({
            version: 1,
            registers: [
              {
                name: "claims",
                fields: ["title", "quantity"],
                actions: ["list", "find", "update"],
                ...patch,
              },
            ],
          }),
        );
      for (const invalid of [
        null,
        [],
        {},
        { version: 2, registers: [allowed] },
        { version: 1, registers: [] },
        { version: 1, registers: [allowed, allowed] },
      ])
        await assert.rejects(read(invalid));
      const original = JSON.stringify(design);
      assert.notEqual(reduced.revision, (await adminManifest(original)).revision);
      mod.behavior = { actions: ["list", "find"], bulk: false };
      await assert.rejects(read());
      mod.behavior = { files: true };
      mod.fields[1].immutable = true;
      await assert.rejects(read());
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-profile-"));
      try {
        const input = path.join(dir, "design.json"),
          config = path.join(dir, "profile.json"),
          bundle = path.join(dir, "bundle");
        fs.writeFileSync(input, original);
        fs.writeFileSync(
          config,
          JSON.stringify({ version: 1, registers: [{ ...allowed, fields: ["accessToken"] }] }),
        );
        await assert.rejects(generateAdmin(input, bundle, config));
        assert.equal(fs.existsSync(bundle), false);
        fs.writeFileSync(config, JSON.stringify(profile));
        await generateAdmin(input, bundle, config);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(bundle, "admin.json"))), reduced);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
