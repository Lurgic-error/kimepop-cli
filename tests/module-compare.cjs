const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { example, runtimes } = require("./fixtures/module-compare.cjs");
const endpoint = "/source/compare";
for (const runtime of runtimes)
  test(
    runtime +
      " compares a saved module with the earlier public declaration and rejects stale or private input",
    { timeout: 120000 },
    async (t) => {
      const { go, home, root, cli, env, gui, base, current, changed, raw, file } = await example(t, runtime);
      const { request } = gui;
      const check = (data, expected) => request(endpoint, data, expected);
      const optional = await check(base);
      assert.deepEqual(optional, {
        module: "claim",
        revision: base.revision,
        compatible: true,
        changes: [{ path: "fields.rating", change: "added", compatible: true }],
      });
      assert.deepEqual(await check({ ...base, baseline: raw }), {
        module: "claim",
        revision: base.revision,
        compatible: true,
        changes: [],
      });
      const baseline = JSON.stringify(changed);
      const report = await check({ ...base, baseline });
      assert.deepEqual(report, {
        module: "claim",
        revision: base.revision,
        compatible: false,
        changes: [
          { path: "fields.note", change: "removed", compatible: false },
          { path: "fields.rating", change: "added", compatible: true },
          { path: "fields.title", change: "changed", compatible: false },
        ],
      });
      for (const data of [
        { ...base, baseline: "{}" },
        { ...base, baseline: '{"name":"claim","name":"claim","fields":{}}' },
        { ...base, baseline: JSON.stringify({ ...changed, name: "other" }) },
        { ...base, module: "other" },
        { ...base, revision: "old" },
        { ...base, baseline: baseline + "; console.log('never')" },
        {
          ...base,
          baseline: JSON.stringify({ ...current, fields: { accessKey: { type: "string", internal: true } } }),
        },
        { ...base, baseline: JSON.stringify({ ...current, imports: ["other.spec.json"] }) },
        { ...base, extra: 1 },
        { ...base, baseline: "x".repeat(262145) },
      ])
        await check(data, 422);
      await request(endpoint, base, 403, "");
      const res = await fetch(gui.origin + endpoint, {
        method: "POST",
        headers: { origin: gui.origin, "content-type": "application/json", "x-kimepop-session": gui.session },
        body: '{"module":"unknown",' + JSON.stringify(base).slice(1),
      });
      assert.equal(res.status, 400);
      await res.body.cancel();
      const badCaller = await fetch(gui.origin + endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "x-kimepop-session": gui.session },
        body: JSON.stringify(base),
      });
      assert.equal(badCaller.status, 403);
      await badCaller.body.cancel();
      assert.equal((await request("/project")).revision, base.revision);
      assert.equal(fs.readFileSync(file, "utf8"), raw);
      // Reference run in a separate local directory, kept outside the saved service.
      const copy = path.join(home, "independent");
      fs.cpSync(root, copy, { recursive: true });
      for (const [text, expected] of [
        [base.baseline, optional],
        [baseline, report],
      ]) {
        fs.writeFileSync(path.join(copy, "previous.json"), text);
        const r = spawnSync(cli[0], [...cli.slice(1), "spec-diff", "claim", "previous.json"], {
          cwd: copy,
          encoding: "utf8",
          env,
          timeout: 30000,
        });
        assert.equal(r.status, expected.compatible ? 0 : 1);
        assert.deepEqual({ ...JSON.parse(r.stdout), revision: base.revision }, expected);
      }
      fs.writeFileSync(file, raw.replace('"type": "integer"', '"internal": true, "type": "integer"'));
      await check(base, 422);
      const fresh = await request("/project");
      assert.notEqual(fresh.revision, base.revision);
      await check({ ...base, revision: fresh.revision }, 422);
      assert.equal((await request("/project")).revision, fresh.revision);
    },
  );
