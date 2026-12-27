const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const gui = require("../../gui/server");

// Generate the same design before and after a draft rename, in two independent
// destinations. A source module cannot be renamed by the existing-project editor.
for (const runtime of ["go", "node"]) {
  test(
    runtime + " generated operation identity survives a draft rename and two reviewed field changes",
    {
      skip:
        process.env.KP_REVIEW_OPERATION_IDS !== "1" ||
        process.env.KP_OPERATIONS_LIVE !== "1" ||
        (runtime === "go" && !process.env.KIMEPOP_GO),
      timeout: 180000,
    },
    async (t) => {
      const { plan, checkPlacement } = await import("../../gui/web/design.mjs");
      const { architectureFor, ownersOf, projectModules } = await import("../../gui/web/project-model.mjs");
      const { prepareReport } = await import("../../gui/web/project-report.mjs");
      const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-reference-")));
      const previous = process.env;
      let root, server;
      t.after(async () => {
        if (server) await new Promise((resolve) => server.close(resolve));
        process.env = previous;
        fs.rmSync(base, { recursive: true, force: true });
      });
      process.env = Object.fromEntries(
        Object.entries(previous).filter(([key]) =>
          /^(HOME|PATH|USER|TMPDIR|GOMAXPROCS|GOTOOLCHAIN|GOFLAGS|GOCACHE|GOMODCACHE|GOPROXY|NODE_PATH|KIMEPOP_GO|KIMEPOP_NODE_CLI)$/.test(
            key,
          ),
        ),
      );
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(base, "private"),
        AUTH_MODE: "jwt",
        APP_ENV: "test",
        NODE_ENV: "test",
      });
      server = await gui({ port: 0, chooseFolder: async () => root });
      const origin = "http://127.0.0.1:" + server.address().port;
      const post = async (route, body = {}, session = "") => {
        const reply = await fetch(origin + route, {
          method: "POST",
          headers: {
            origin,
            connection: "close",
            "x-kimepop-session": session,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
        assert.equal(reply.status, 200, route + " returned " + reply.status);
        return route === "/generate" ? unzipSync(new Uint8Array(await reply.arrayBuffer())) : reply.json();
      };
      const order = {
        name: "order",
        domain: "",
        fields: [{ name: "title", type: "string", required: true, array: false, arg: "" }],
        statuses: [],
        behavior: { actions: ["list", "find"], permissions: { read: "dispatch:read" } },
      };
      const draft = {
        version: 1,
        name: "dispatch",
        database: "sqlite",
        nodeDatabase: "sqlite",
        runtime,
        enterprise: false,
        modules: [order],
      };
      draft.architecture = architectureFor(draft);
      draft.architecture.requirements = [
        {
          id: "DISPATCH-1",
          service: "dispatch",
          module: "",
          workflow: "",
          rule: "",
          operation: "",
          test: "",
          owner: "Dispatch",
          criteria: "Keep the named read grant.",
        },
      ];
      const first = draft.architecture;
      const resource = first.resources[0];
      const generate = async (directory, prefix) => {
        const stage = path.join(base, directory);
        root = path.join(stage, draft.name);
        const archive = await post("/generate", plan(draft));
        for (const [file, bytes] of Object.entries(archive)) {
          const target = path.resolve(stage, file);
          assert.ok(target.startsWith(root + path.sep));
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, bytes);
        }
        fs.writeFileSync(path.join(root, ".env"), "API_PREFIX=" + prefix + "\n", { mode: 0o600 });
        fs.writeFileSync(path.join(root, "notes.md"), "Authored file", { flag: "wx" });
      };
      const inspect = async (name, prefix) => {
        const { session } = await post("/choose");
        const { design, revision } = await post("/project", {}, session);
        const a = design.architecture;
        assert.equal(a.project.id, first.project.id);
        assert.equal(a.services[0].id, first.services[0].id);
        assert.equal(a.resources[0].id, resource.id);
        assert.equal(a.resources[0].fields.title, resource.fields.title);
        assert.equal(a.resources[0].name, name);
        const report = await prepareReport({
          a,
          services: ownersOf(design),
          modules: projectModules(design),
          apiReference: async (owner) => {
            assert.equal(owner, draft.name);
            return post("/admin", { action: "describe", report: true }, session);
          },
          confirmReference: async () =>
            assert.equal((await post("/project", {}, session)).revision, revision),
        });
        const reference = report.sections.find((s) => s.title === "API reference");
        const rows = reference.body.map((row) =>
          Object.fromEntries(reference.head.map((key, i) => [key, row[i]])),
        );
        const mounted = prefix + "/" + name + "s";
        assert.ok(rows.some((r) => r.Path === mounted));
        assert.ok(rows.some((r) => r.Path === mounted + "/{" + name + "Id}"));
        assert.ok(rows.every((r) => r.Module === name && r.Path.startsWith(mounted)));
        const reads = rows.filter((r) => [mounted, mounted + "/{" + name + "Id}"].includes(r.Path));
        assert.ok(reads.every((r) => r.Permission === "dispatch:read"));
        const ids = rows.map((r) => r["Operation ID"]).sort();
        assert.ok(ids.includes(resource.id + "/GET"));
        assert.ok(ids.includes(resource.id + "/GET/{}"));
        assert.equal(new Set(ids).size, rows.length);
        assert.equal(fs.readFileSync(path.join(root, "notes.md"), "utf8"), "Authored file");
        return { ids, session, design, revision };
      };
      await generate("original", "/sales/v4");
      const original = await inspect("order", "/sales/v4");
      const next = { ...order, name: "shipment" };
      draft.architecture = checkPlacement(draft, order, next);
      draft.modules = [next];
      await generate("renamed", "/routing/v8");
      let current = await inspect("shipment", "/routing/v8");
      assert.deepEqual(current.ids, original.ids);
      for (const index of [true, false]) {
        const { session, design, revision } = current;
        const title = design.modules
          .find((m) => m.name === "shipment")
          .fields.find((f) => f.name === "title");
        // Match the field form. Unchecking the only setting removes its object.
        if (index) title.options = { index: true };
        else delete title.options;
        const review = await post("/review", { task: "generate", revision, design }, session);
        assert.ok(review.files.length > 0);
        const result = await post("/apply", { id: review.id }, session);
        assert.equal(result.state, "saved");
        current = await inspect("shipment", "/routing/v8");
        assert.notEqual(current.revision, revision);
        assert.deepEqual(current.ids, original.ids);
        const saved = current.design.modules
          .find((m) => m.name === "shipment")
          .fields.find((f) => f.name === "title");
        assert.equal(Boolean(saved.options?.index), index);
      }
      t.diagnostic(
        runtime + " · " + original.ids.length + " operation IDs checked across four source catalogues",
      );
    },
  );
}
