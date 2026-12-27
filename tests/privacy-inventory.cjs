const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { runtimes, fixture } = require("./fixtures/privacy-inventory.cjs");
for (const runtime of runtimes)
  test(
    runtime + " returns public privacy inventory and synthetic rows from the same saved source only",
    { timeout: 180000 },
    async (t) => {
      const { gui, revision, file, saved, run, g } = await fixture(t, runtime);
      const { request } = gui;
      const data = { revision, action: "inventory" };
      const url = "/source/privacy";
      const inventory = await request(url, data);
      assert.equal(inventory.revision, revision);
      assert.equal(inventory.hidden, 2);
      assert.doesNotMatch(JSON.stringify(inventory), /privateKey|internalMemo|authored-example|@/i);
      assert.equal(inventory.fields.length, 9); // The object and both child paths are separate rows.
      assert.equal(inventory.fields.filter((f) => f.classification === "suspected").length, 2);
      const email = inventory.fields.find((f) => f.module === "claim" && f.field === "email");
      assert.deepEqual(email, {
        module: "claim",
        field: "email",
        type: "email",
        classification: "suspected",
        exported: false,
      });
      assert.equal(inventory.fields.find((f) => f.field === "contact.phone").classification, "suspected");
      assert.equal(inventory.fields.find((f) => f.field === "title" && f.module === "claim").exported, g);
      const declared = JSON.parse(run("privacy", "inventory"));
      assert.deepEqual(
        inventory.fields,
        declared
          .filter((x) => !["internalMemo", "privateKey"].includes(x.field))
          .map(({ module, field, type, classification, exported }) => ({
            module,
            field,
            type,
            classification,
            exported,
          })),
      );
      const fixtureRequest = { revision, action: "fixtures", module: "claim", count: 3 };
      const demo = await request(url, fixtureRequest);
      assert.deepEqual(Object.keys(demo).sort(), ["module", "revision", "rows"]);
      assert.equal(demo.module, "claim");
      assert.equal(demo.revision, revision);
      assert.equal(demo.rows.length, 3);
      assert.doesNotMatch(JSON.stringify(demo), /privateKey|internalMemo|authored-example|tags|contact/);
      assert.equal(demo.rows[0].email, "sample-1@example.invalid");
      assert.equal(demo.rows[2].title, "sample-3");
      const generated = JSON.parse(run("privacy", "fixtures", "claim", "--count", "3"));
      assert.deepEqual(
        demo.rows,
        generated.map(({ email, title, score }) => ({ email, title, score })),
      );
      await request(url, data, 403, "");
      for (const malformed of [
        { ...data, extra: 1 },
        { ...data, action: "wrong" },
        ...["1", 0, -1, 1.5, 10001, Number.MAX_SAFE_INTEGER, null].map((count) => ({
          ...fixtureRequest,
          count,
        })),
        { ...fixtureRequest, module: "users" },
        { ...fixtureRequest, module: "unknown" },
        { ...fixtureRequest, module: ["claim"] },
        { ...fixtureRequest, module: "team", input: "file" },
      ])
        await request(url, malformed, 422);
      assert.equal((await request("/project")).revision, revision);
      assert.equal(fs.readFileSync(file, "utf8"), saved);
      fs.appendFileSync(file, "\n");
      await request(url, data, 422);
      await request(url, fixtureRequest, 422);
      const duplicate = saved.replace('"fields":{', '"fields":{"score":{"type":"integer","internal":true},');
      assert.notEqual(duplicate, saved);
      fs.writeFileSync(file, duplicate);
      const next = await request("/project");
      await request(url, { ...data, revision: next.revision }, 422);
      await request(url, { ...fixtureRequest, revision: next.revision }, 422);
      const body = '{"module":"other",' + JSON.stringify(fixtureRequest).slice(1);
      const malformed = await fetch(gui.origin + url, {
        method: "POST",
        body,
        headers: {
          "x-kimepop-session": gui.session,
          origin: gui.origin,
          "content-type": "application/json",
        },
      });
      assert.equal(malformed.status, 400);
      await malformed.body.cancel();
    },
  );
for (const runtime of runtimes)
  test(
    runtime + " synthetic downloads enforce both CLI budgets before public projection",
    { timeout: 180000 },
    async (t) => {
      const { gui, revision, file, run, saved } = await fixture(t, runtime, { large: true });
      const data = (module, count) => ({ revision, action: "fixtures", module, count });
      const url = "/source/privacy";
      const { request } = gui;
      const claim = data("claim", 10000);
      await request(url, claim, 403, "");
      await request(url, { ...claim, actor: "operator" }, 422);
      await request(url, { ...claim, fields: ["title"] }, 422);
      const sample = await request(url, data("claim", 101));
      assert.equal(sample.rows.length, 101);
      const report = await request(url, { revision, action: "inventory" });
      assert.deepEqual(report.maxRows, { claim: 10000, team: 6250 });
      assert.doesNotMatch(JSON.stringify(report), /privateKey|internalMemo|authored-example/i);
      for (const input of [claim, data("team", 6250), data("claim", 1)]) {
        const result = await request(url, input);
        assert.equal(result.revision, revision);
        assert.equal(result.module, input.module);
        assert.equal(result.rows.length, input.count);
        const bytes = Buffer.byteLength(JSON.stringify(result));
        assert.ok(bytes < 16 << 20);
        if (input === claim) assert.ok(bytes > 1 << 20, "exercise a response bigger than 1 MiB");
        const expected = JSON.parse(run("privacy", "fixtures", input.module, "--count", String(input.count)));
        assert.equal(expected.length, input.count);
        const keys =
          input.module === "claim"
            ? ["billingReference", "deliveryReference", "displayLabel", "email", "score", "title"]
            : ["title", "amount", ...Array.from({ length: 13 }, (_, i) => "cost" + (i + 1))];
        assert.ok(
          result.rows.every(
            (row, i) =>
              Object.keys(row).length === keys.length &&
              keys.every((k) => Object.hasOwn(row, k) && row[k] === expected[i][k]) &&
              row.title === "sample-" + (i + 1),
          ),
          "the whole projection must match that row of the trusted CLI output",
        );
        t.diagnostic(
          input.module + " " + input.count + " rows, " + keys.length + " public fields, " + bytes + " bytes",
        );
      }
      for (const [module, count] of [
        ["claim", 10001],
        ["team", 6251],
      ]) {
        await request(url, data(module, count), 422);
        assert.throws(
          () => run("privacy", "fixtures", module, "--count", String(count)),
          (e) => typeof e.status === "number" && e.status > 0 && !e.stdout,
        );
      }
      assert.equal(fs.readFileSync(file, "utf8"), saved);
      assert.equal((await request("/project")).revision, revision);
      fs.appendFileSync(file, "\n");
      await request(url, claim, 422);
    },
  );
