const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const project = require("../gui/project");
const { example, go } = require("./fixtures/permission-examples.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime + " route explanations match the permission CLI without exposing stored data",
    { skip: runtime === "go" && !go, timeout: 240000 },
    async (t) => {
      const f = example(t, runtime, true);
      const p = project(f.root, f.cli);
      f.cleanup.push(() => p.console.close());
      const call = (d) => p.console.handle("admin", d);
      const { archiveScope, revision, routes } = await call({ action: "describe" });
      assert.ok(routes.every((r) => !r.example));
      const docs = await call({ action: "describe", permissionExamples: true });
      const excluded = ["GET /local-api/claims/{claimId}/audit", "PATCH /local-api/claims/bulk"];
      if (runtime === "go")
        excluded.push("GET /local-api/notes/export", "GET /local-api/notes/{noteId}/files");
      for (const route of excluded) {
        const row = docs.routes.find((r) => r.id === route);
        assert.ok(row, "Expected real auxiliary route " + route);
        assert.equal(row.example, undefined);
      }
      const base = {
        action: "explainPermission",
        revision,
        archiveScope,
        route: "GET /local-api/claims/{claimId}",
        grants: "exact",
        principal: "human",
        creator: false,
        assignment: "none",
        humanGrant: true,
      };
      let checks = 0;
      const compare = async (input, expected, module, action, permissions) => {
        const request = { ...base, ...input };
        assert.ok(
          routes.find((r) => r.id === request.route),
          "Generated route " + request.route,
        );
        assert.equal(docs.routes.find((r) => r.id === request.route).example?.action, action);
        const result = await call(request);
        assert.equal(result.route, request.route);
        assert.equal(result.revision, revision);
        assert.equal(result.allowed, expected, action + " expected decision");
        assert.ok(
          !JSON.stringify(result).match(/fixtureOwner|fixtureReader|fixtureRow|internal-test-claim/i),
        );
        const grants = [...permissions];
        if (request.humanGrant) grants.push("workflow:human");
        if (request.assignment !== "none")
          grants.push(
            module + ":assigned:" + (request.assignment === "matching" ? "fixtureRow" : "otherRow"),
          );
        const detail = f.run(
          "permissions",
          "explain",
          "--module",
          module,
          "--action",
          action,
          "--actor",
          request.creator ? "fixtureOwner" : "fixtureReader",
          "--grants",
          grants.join(",") || "unrelated:example",
          "--claims",
          JSON.stringify({ principalType: request.principal }),
          "--record",
          JSON.stringify({ [module + "Id"]: "fixtureRow", createdBy: { userId: "fixtureOwner" } }),
        );
        assert.equal(detail.split(" ")[0], result.allowed ? "allow" : "deny", action + " CLI parity");
        assert.match(detail, /Synthetic declaration check only/);
        checks++;
        return result;
      };
      const claim = (data, allowed, grants = ["claim:read"]) =>
        compare(data, allowed, "claim", "find", grants);
      assert.equal((await claim({}, false)).reason, "assignment");
      assert.equal((await claim({ creator: true }, true)).reason, "creator");
      assert.equal((await claim({ assignment: "matching" }, true)).reason, "assigned");
      await claim({ assignment: "other" }, false);
      await claim({ assignment: "matching", principal: "service" }, false);
      await claim({ assignment: "matching", humanGrant: false }, false);
      await claim({ creator: true, humanGrant: false }, false);
      await claim({ grants: "wildcard" }, false, ["*"]);
      await claim({ grants: "wildcard", assignment: "matching" }, true, ["*"]);
      await claim({ grants: "none", creator: true }, false, []);
      await compare({ route: "POST /local-api/claims", assignment: "matching" }, false, "claim", "create", [
        "claim:create",
      ]);
      const route = (id, other = {}) => ({ route: id, humanGrant: false, ...other });
      await compare(route("GET /local-api/notes/{noteId}"), false, "note", "find", ["note:read"]);
      await compare(route("GET /local-api/notes/{noteId}", { creator: true }), true, "note", "find", [
        "note:read",
      ]);
      await compare(route("GET /local-api/products"), true, "product", "list", ["inventory:read"]);
      const query = "GET /local-api/products/by-title";
      await compare(route(query, { grants: "action" }), false, "product", "byTitle", ["stock:query"]);
      await compare(route(query, { grants: "read" }), false, "product", "byTitle", ["inventory:read"]);
      await compare(route(query), true, "product", "byTitle", ["stock:query", "inventory:read"]);
      if (runtime === "go") {
        await compare(route("GET /local-api/register-entries"), true, "registerEntry", "list", [
          "registerEntry:read",
        ]);
        await compare(route("POST /local-api/register-entries"), false, "registerEntry", "create", [
          "registerEntry:create",
        ]);
      }
      t.diagnostic(checks + " actual " + runtime + " CLI decisions matched");
      for (const bad of [
        { archiveScope: "" },
        { revision: "old" },
        { module: "note" },
        { actor: "internal-test-claim" },
        { record: {} },
        { claims: {} },
        { grants: ["*"] },
        { grants: "action" },
        { principal: "admin" },
        { assignment: null },
        { creator: 1 },
        { route: ["GET /local-api/claims"] },
        { route: "GET /local-api/claims/{claimId}/audit" },
        { route: "GET /local-api/claims/export" },
        { route: "GET /local-api/claims/{claimId}/files" },
        ...excluded.map((route) => ({ route })),
        { route: "GET /api/v1/claims" },
        { route: null },
      ]) {
        await assert.rejects(
          call({ ...base, ...bad }),
          (e) =>
            !e.message.includes("internal-test-claim") &&
            /access|example|session|service|project|permission|registered|changed/i.test(e.message),
        );
      }
      assert.equal(p.read().revision, revision);
      // Simulate partially copied output after a permission change. Generated
      // route metadata is still internally consistent but differs from the spec.
      const edited =
        runtime === "go"
          ? ["docs/API.md", "internal/modules/note/module_gen.go"]
          : ["src/modules/note/docs/API.md", "src/modules/note/_generated/permissions.js"];
      const originals = edited.map((file) => fs.readFileSync(path.join(f.root, file), "utf8"));
      for (const [i, file] of edited.entries()) {
        const changed = originals[i].replaceAll("note:read", "other:read");
        assert.notEqual(changed, originals[i]);
        fs.writeFileSync(path.join(f.root, file), changed);
      }
      const older = await call({ action: "describe" });
      await assert.rejects(
        call({
          ...base,
          revision: older.revision,
          archiveScope: older.archiveScope,
          route: "GET /local-api/notes/{noteId}",
          creator: true,
          humanGrant: false,
        }),
        /saved|regenerate|source|unsupported|service/i,
      );
      edited.forEach((file, i) => fs.writeFileSync(path.join(f.root, file), originals[i]));
      assert.equal(p.read().revision, revision);
      const file = f.spec("claim"),
        source = fs.readFileSync(file, "utf8");
      fs.writeFileSync(file, source.replace(/"recordScope"\s*:\s*"assigned"/, '"recordScope":"creator"'));
      assert.notEqual(fs.readFileSync(file, "utf8"), source);
      await assert.rejects(call(base), /changed|project|saved|refresh/i);
      const fresh = await call({ action: "describe" });
      const changed = { ...base, revision: fresh.revision, archiveScope: fresh.archiveScope };
      await assert.rejects(call(changed), /example options/i);
      // Even a valid choice for the newly saved scope cannot override an older
      // generated module which still declares an assignment requirement.
      await assert.rejects(
        call({ ...changed, humanGrant: false }),
        /saved|regenerate|source|unsupported|service/i,
      );
      if (runtime === "node") {
        const marker = path.join(f.dir, "executed");
        fs.writeFileSync(
          file,
          "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ",'x');" + source,
        );
        await assert.rejects(call(base));
        assert.equal(fs.existsSync(marker), false);
      }
    },
  );
