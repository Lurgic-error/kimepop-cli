const test = require("node:test");
const assert = require("node:assert/strict");
const privacy = require("../gui/privacy-inventory");

test("privacy envelope admits an exact 8 MiB file, rejects ambiguous metadata and never reflects input", async () => {
  const content = Buffer.alloc(8 << 20, 32);
  content.write("[]");
  const meta = { action: "discover", module: "claim", revision: "test", approved: true };
  const body = JSON.stringify({ ...meta, input: content.toString("base64") });
  const parsed = await privacy.decode(body);
  assert.ok(Buffer.from(parsed.input, "base64").equals(content));
  assert.deepEqual(await privacy.decode('{"action":"inventory","revision":"test"}'), {
    action: "inventory",
    revision: "test",
  });
  for (const text of [
    '{"action":"discover","action":"fixtures"}',
    '{"input":"sensitive","Input":"other"}',
    '{"input":"sensitive",' + body.slice(1),
    '{"\\u0061ction":"sensitive",' + body.slice(1),
    JSON.stringify({ ...meta, input: Buffer.alloc((8 << 20) + 1).toString("base64") }),
    JSON.stringify({ ...meta, input: "Zh==" }),
    JSON.stringify({ ...meta, input: "c2Vuc2l0aXZl " }),
    JSON.stringify({ ...meta, input: ["sensitive"] }),
    JSON.stringify({ ...meta, module: "x".repeat(9000), input: "W10=" }),
  ]) {
    await assert.rejects(privacy.decode(text), (error) => !error.message.includes("sensitive"));
  }
});

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { service, samples, register, encode, url } = require("./fixtures/privacy-input.cjs");
const { runtimes, fixture } = require("./fixtures/privacy-inventory.cjs");
const threshold = { subject: "member", groups: ["district"], minimum: 5 };

test("Node privacy remains limited to the native inventory and fixture commands", async (t) => {
  const { gui, revision } = await fixture(t, "node");
  const report = await gui.request(url, { revision, action: "inventory" });
  assert.equal(report.tools, undefined);
  for (const action of ["discover", "register", "anonymize", "release", "pseudonymize"])
    await gui.request(
      url,
      {
        revision,
        action,
        module: "team",
        approved: true,
        input: encode([{ title: "one" }]),
        ...(["release", "anonymize"].includes(action) && threshold),
      },
      422,
    );
});

if (runtimes.includes("go")) {
  test("Go file reports use the approved saved declaration, match four CLI results and rotate pseudonyms per file", async (t) => {
    const { gui, revision, operation, compare, file, saved } = await service(t);
    const before = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("kp-declarations-"));
    const report = await gui.request(url, { revision, action: "inventory" });
    assert.doesNotMatch(JSON.stringify(report), /privateKey|internalMemo|authored-example|north|south/);
    assert.ok(Array.isArray(report.tools));
    const survey = report.tools.find((s) => s.module === "survey");
    assert.deepEqual(survey, {
      module: "survey",
      subjects: ["member", "memo"],
      groups: ["active", "district"],
      fields: ["active", "district", "member", "memo"],
      register: true,
    });
    assert.equal(report.tools.find((s) => s.module === "claim").register, false);
    for (const action of ["discover", "register", "anonymize", "release"]) {
      const data = action === "register" ? register : samples;
      const grouped = action === "release" || action === "anonymize";
      const options = grouped
        ? { ...threshold, groups: action === "release" ? ["district", "active"] : ["district"] }
        : {};
      const result = await gui.request(url, operation(action, data, options));
      const rows = compare(
        action,
        data,
        ...(grouped
          ? ["--group", options.groups.join(","), "--subject", options.subject, "--minimum", "5"]
          : []),
      );
      assert.deepEqual(result, { revision, module: "survey", action, rows });
      assert.doesNotMatch(JSON.stringify(result), /sample-|example\.invalid|south/);
      if (action === "discover")
        assert.deepEqual(rows, [{ field: "memo", classification: "unclassified", detectors: ["email"] }]);
      if (action === "anonymize") assert.deepEqual(rows, [{ district: "north", count: 5 }]);
      if (action === "release")
        assert.deepEqual(
          rows,
          Array.from({ length: 5 }, () => ({ district: "north", active: true })),
        );
      if (grouped)
        assert.deepEqual(
          (await gui.request(url, operation(action, data, { ...options, minimum: 6 }))).rows,
          [],
        );
    }
    const first = await gui.request(url, operation("pseudonymize"));
    const second = await gui.request(url, operation("pseudonymize"));
    assert.deepEqual(Object.keys(first).sort(), ["action", "module", "revision", "rows"]);
    assert.equal(first.rows.length, samples.length);
    for (const row of first.rows) {
      assert.deepEqual(Object.keys(row).sort(), survey.fields);
      for (const value of Object.values(row)) assert.ok(/^[a-zA-Z0-9_-]{43}$/.test(value));
    }
    assert.ok(first.rows[0].member === first.rows[6].member);
    assert.ok(first.rows[0].member !== second.rows[0].member);
    const max = Buffer.alloc(8 << 20, 32);
    max.write(JSON.stringify(samples));
    const big = await gui.request(url, operation("discover", [], { input: max.toString("base64") }));
    assert.deepEqual(big.rows[0].detectors, ["email"]);
    assert.equal(fs.readFileSync(file, "utf8"), saved);
    assert.equal((await gui.request("/project")).revision, revision);
    assert.deepEqual(
      fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("kp-declarations-")),
      before,
    );
  });

  test("Go file tools reject protected fields, malformed rows, invalid scope and conflicting subjects before a download", async (t) => {
    const { gui, file, operation } = await service(t);
    const input = operation("discover");
    await gui.request(url, input, 403, "");
    for (const extra of [
      { action: "other" },
      { module: "" },
      { module: [] },
      { module: "../survey" },
      { module: "users" },
      { action: "x".repeat(256) },
      { approved: false },
      { approved: 1 },
      { approved: undefined },
      { count: 5 },
      { key: "unused" },
      { file: "approved.json" },
      { input: undefined },
      { input: encode([null]) },
      { input: encode([]) },
      { input: encode([{}]) },
      { module: "claim", input: encode([{ privateKey: "omitted" }]) },
      { module: "claim", input: encode([{ internalMemo: "omitted" }]) },
      { module: "claim", input: encode([{ contact: { unknown: "omitted" } }]) },
      { input: Buffer.from('[{"member":"a","Member":"b"}]').toString("base64") },
      { input: Buffer.from('[{"member":"a","member":"b"}]').toString("base64") },
      { input: Buffer.from('[{"member":"\\uD800"}]').toString("base64") },
      { input: Buffer.from([0xc0, 0x80]).toString("base64") },
      { input: encode({}) },
      { input: encode(Array(10001).fill(samples[0])) },
    ])
      await gui.request(url, { ...input, ...extra }, 422);
    for (const extra of [
      { minimum: 4 },
      { minimum: "5" },
      { minimum: 10001 },
      { minimum: 6.1 },
      { subject: "district" },
      { groups: ["district", "district"] },
      { groups: "active" },
      { groups: ["district", "memo"] },
      { subject: "a".repeat(256) },
      { groups: [] },
      { groups: [["district"]] },
      { groups: ["district", "active"], action: "anonymize" },
      { groups: ["district", "active", "memo", "member", "other"] },
      { input: encode([...samples, { ...samples[0], district: "south" }]) },
    ])
      await gui.request(url, operation("release", samples, { ...threshold, ...extra }), 422);
    for (const invalid of [
      { fields: ["memo"] },
      { owner: "sample@example.invalid" },
      { retentionDays: 0 },
      { extra: true },
    ])
      await gui.request(url, operation("register", [{ ...register[0], ...invalid }]), 422);
    await gui.request(url, operation("register", register, { module: "claim" }), 422);
    const bad = await fetch(gui.origin + url, {
      method: "POST",
      body: JSON.stringify(operation("pseudonymize", [{ confidentialSample: "privateSample" }])),
      headers: { origin: gui.origin, "content-type": "application/json", "x-kimepop-session": gui.session },
    });
    assert.equal(bad.status, 422);
    assert.doesNotMatch(await bad.text(), /confidentialSample|privateSample|stdin|kp-declarations-/);
    fs.appendFileSync(file, "\n");
    await gui.request(url, input, 422);
  });
}
