const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomBytes, createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { testEnvironment } = require("../scripts/verify-gui.cjs");
const { normalizeSpec, specFileBody } = require("../utils/spec");
const club = { module: "team", via: "team", forward: true, fields: ["name"] };
const members = { module: "member", via: "team", fields: ["name"], limit: 1 };

function missingDependency(runtime, driver) {
  if (runtime === "go" && !process.env.KIMEPOP_GO) return "Set KIMEPOP_GO to the built CLI";
  if (driver === "postgres" && !process.env.KP_PRIVATE_PG_BIN) return "Set KP_PRIVATE_PG_BIN";
  const packages = ["jsonwebtoken"];
  if (runtime === "node") packages.push("knex", "mingo", driver === "sqlite" ? "better-sqlite3" : "pg");
  for (const name of packages) {
    try {
      require.resolve(name);
    } catch {
      return "Provide " + name + " via NODE_PATH";
    }
  }
  return false;
}

test("Node relation declarations survive regeneration and reject ambiguous inputs", () => {
  const raw = {
    name: "member",
    storage: "relational",
    fields: { team: { type: "ref", to: "team" } },
    relations: { club },
  };
  assert.deepEqual(specFileBody(normalizeSpec(raw)).relations, raw.relations);
  const docs = require("../generators/swagger").generateSwagger(normalizeSpec(raw));
  assert.equal(docs.split("x-kimepop-relations: " + JSON.stringify(raw.relations)).length, 3);
  assert.equal(docs.split("name: expand").length, 3);
  for (const patch of [
    { storage: undefined },
    { relations: { constructor: club } },
    { relations: { club: { ...club, limit: 2 } } },
    { relations: { club: { ...club, module: "other/../x" } } },
    { relations: { club: { ...club, fields: ["name", "name"] } } },
    { relations: { club: { ...club, raw: true } } },
    { relations: { club: { ...club, fields: ["*"] } } },
    { fields: { ...raw.fields, relations: { type: "string" } } },
  ])
    assert.throws(() => normalizeSpec({ ...raw, ...patch }), /relation/i);
});
for (const runtime of ["go", "node"])
  for (const driver of ["sqlite", "postgres"]) {
    test(
      runtime + " " + driver + " scoped one-hop HTTP expansion, regeneration and recovery",
      {
        timeout: 180000,
        skip: missingDependency(runtime, driver),
      },
      async (t) => {
        const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-rel-")));
        t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
        const root = path.join(cwd, "sports");
        const pg =
          driver === "postgres" &&
          (await require("./fixtures/private-postgres.cjs")(t, {
            localSocket: runtime === "go" && process.env.KP_RELATIONAL_BACKUPS === "1",
          }));
        if (pg) {
          await pg.sql("CREATE DATABASE kp_sports");
          t.diagnostic(pg.version);
        }
        const env = {
          ...testEnvironment(process.env, cwd),
          DATABASE_URL: pg ? pg.uri("kp_sports") : path.join(cwd, "sports.db"),
          DB_DRIVER: driver,
          AUTH_MODE: "jwt",
          JWT_SECRET: randomBytes(48).toString("hex"),
          NODE_ENV: "test",
          APP_ENV: "development",
          LOG_LEVEL: "silent",
        };
        const cli =
          runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
        const execute = (...args) =>
          spawnSync(cli[0], [...cli.slice(1), ...args], {
            cwd: args[0] === "new" ? cwd : root,
            env,
            encoding: "utf8",
            timeout: 60000,
          });
        const run = (...args) => {
          const r = execute(...args);
          assert.equal(r.status, 0, args[0] + " failed for " + runtime + " " + driver);
          return r.stdout;
        };
        run("new", "sports", "--db", driver);
        run(
          "m",
          "team",
          "-f",
          "name:string!,note:string",
          "--module-options",
          JSON.stringify({ storage: "relational", recordScope: "creator" }),
        );
        run(
          "m",
          "member",
          "-f",
          "name:string!,team:ref(team)",
          "--module-options",
          JSON.stringify({ storage: "relational", relations: { club } }),
        );
        const source = (name) =>
          path.join(
            root,
            runtime === "go" ? "internal/modules" : "src/modules",
            name,
            name + ".spec." + (runtime === "go" ? "json" : "js"),
          );
        const write = (name, spec) =>
          fs.writeFileSync(
            source(name),
            (runtime === "go" ? "" : "module.exports = ") +
              JSON.stringify(spec, null, 2) +
              (runtime === "go" ? "\n" : ";\n"),
          );
        const team = require(source("team"));
        const configured = { ...team, relations: { members } };
        write("team", configured);
        run("generate");
        run("migrate", "create", "native");
        run("migrate", "apply");
        run("migrate", "verify");
        const stateDir = path.join(cwd, "runtime");
        fs.mkdirSync(stateDir);
        const server = require("../gui/operation-runtime").runtime(
          { root, stateDir, env: () => env },
          () => {},
          () => {},
        );
        t.after(() => server.stop());
        const start = () =>
          server.start(
            { name: "sports", runtime, database: driver, modules: [{ name: "team" }, { name: "member" }] },
            "test",
            new AbortController().signal,
            [],
          );
        await start();
        async function req(
          route,
          { user = "ann", method = "GET", body, grants = ["team:*", "member:*"], want = 200 } = {},
        ) {
          const token = require("jsonwebtoken").sign({ userId: user, permissions: grants }, env.JWT_SECRET, {
            expiresIn: "3m",
          });
          const response = await fetch(server.origin() + "/api/v1/" + route, {
            method,
            headers: { authorization: "Bearer " + token, "content-type": "application/json" },
            body: body && JSON.stringify(body),
            signal: AbortSignal.timeout(6000),
          });
          assert.equal(response.status, want, method + " " + route + " returned " + response.status);
          return (await response.json()).data;
        }
        const add = (route, body, user) => req(route, { body, user, method: "POST", want: 201 });
        const { teamId } = await add("teams", { name: "North", note: "omitted" });
        const first = await add("members", { name: "Anne", team: teamId });
        await add("members", { name: "Wei", team: teamId });
        await add("members", { name: "Jo" });
        const detail = "members/" + first.memberId;
        const expect = { count: 1, items: [{ teamId, name: "North" }] };
        const empty = { count: 0, items: [] };
        const verify = async () => {
          const page = await req("members?expand=club&sort=name");
          assert.deepEqual(
            page.map((r) => r.relations?.club),
            [expect, empty, expect],
          );
          assert.deepEqual((await req(detail + "?expand=club")).relations.club, expect);
          assert.equal((await req(detail)).relations, undefined);
          assert.deepEqual((await req(detail + "?expand=club", { user: "peer" })).relations.club, empty);
          const reverse = (await req("teams/" + teamId + "?expand=members")).relations.members;
          assert.equal(reverse.count, 2);
          assert.equal(reverse.items.length, 1);
          assert.deepEqual(Object.keys(reverse.items[0]).sort(), ["memberId", "name"]);
          await req("members?expand=club", { grants: ["member:*"], want: 403 });
          await req("teams?expand=members", { grants: ["team:*"], want: 403 });
          for (const q of ["club,club", "bad", "club&expand=club", ""])
            await req(detail + "?expand=" + q, { want: 400 });
        };
        await verify();
        await server.stop();
        if (runtime === "node") {
          const member = require(source("member"));
          write("team", {
            ...configured,
            fields: { ...team.fields, note: { type: "string", internal: true } },
          });
          write("member", { ...member, relations: { club: { ...club, fields: ["note"] } } });
          assert.notEqual(execute("generate").status, 0, "internal field projection must fail");
          write("team", configured);
          for (const invalid of [
            { ...club, fields: ["unknown"] },
            { ...club, via: "name" },
            { ...club, module: "missing" },
          ]) {
            write("member", { ...member, relations: { club: invalid } });
            assert.notEqual(execute("generate").status, 0);
          }
          write("member", member);
        }
        const policy = path.join(
          root,
          runtime === "go"
            ? "internal/modules/member/hooks.go"
            : "src/modules/member/policies/member.policy.js",
        );
        fs.appendFileSync(policy, "\n// Authored fixture\n");
        const authored = fs.readFileSync(policy, "utf8");
        run("upgrade", "--dry-run");
        run("upgrade", "--allow-dirty");
        run("generate");
        assert.equal(fs.readFileSync(policy, "utf8"), authored);
        run("migrate", "verify");
        await start();
        await verify();
        await server.stop();
        if (!pg || process.env.KP_RELATIONAL_BACKUPS === "1") {
          env.KIMEPOP_BACKUP_PATH = path.join(cwd, pg ? "before.kpbackup" : "before.db");
          const target = pg ? "kp_recovered" : path.join(cwd, "restored.db");
          if (pg?.maintenance) env.DATABASE_URL = pg.maintenance("kp_sports");
          const output = run("backup");
          const digest = createHash("sha256").update(fs.readFileSync(env.KIMEPOP_BACKUP_PATH)).digest("hex");
          if (runtime === "node") {
            const receipt = JSON.parse(output);
            assert.equal(receipt.revision, 1);
            assert.equal(receipt.sha256, digest);
          }
          assert.notEqual(execute("restore", target, "0".repeat(64)).status, 0);
          run("restore", target, digest);
          env.DATABASE_URL = pg ? pg.uri(target) : target;
          run("migrate", "verify");
        } else t.diagnostic("PostgreSQL backup and restore not requested");
        await start();
        await verify();
        if (env.KIMEPOP_BACKUP_PATH) t.diagnostic("Verified fresh-target restore and HTTP reads after restart");
        await req("teams/" + teamId + "/archive", { method: "PATCH", body: { reason: "retired" } });
        assert.deepEqual((await req(detail + "?expand=club")).relations.club, empty);
      },
    );
  }
