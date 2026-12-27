const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  { spawnSync } = require("node:child_process");
const fixture = (name) => path.join(__dirname, "fixtures", "report-relations." + name);
for (const db of ["sqlite", "postgres"])
  for (const runtime of ["node", "go"])
    test(
      runtime + " " + db + " report models resolve declared links inside the authorized scope",
      {
        skip:
          (runtime === "go" && !process.env.KIMEPOP_GO) ||
          (db === "postgres" && !process.env.KP_PRIVATE_PG_BIN),
      },
      async (t) => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-models-")));
        t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
        const root = path.join(dir, "sports");
        const go = runtime === "go";
        const run = (...args) => {
          const cmd = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
          const result = spawnSync(cmd[0], [...cmd.slice(1), ...args], {
            cwd: args[0] === "new" ? dir : root,
            encoding: "utf8",
            timeout: 60000,
          });
          assert.equal(result.status, 0, "CLI " + args[0] + " failed");
        };
        run("new", "sports", "--db", db);
        run("m", "team", "-f", "name:string!,note:string", "--module-options", '{"storage":"relational"}');
        run(
          "m",
          "member",
          "-f",
          "name:string!,team:ref(team)",
          "--module-options",
          JSON.stringify({
            storage: "relational",
            relations: { club: { module: "team", via: "team", forward: true, fields: ["name"] } },
          }),
        );
        const source = path.join(
          root,
          go ? "internal/modules/team/team.spec.json" : "src/modules/team/team.spec.js",
        );
        const spec = require(source);
        spec.fields.note = { type: "string", internal: true };
        spec.relations = { members: { module: "member", via: "team", fields: ["name"], limit: 1 } };
        fs.writeFileSync(
          source,
          (go ? "" : "module.exports = ") + JSON.stringify(spec, null, 2) + (go ? "\n" : ";\n"),
        );
        run("generate");
        if (db === "sqlite") {
          const authored = path.join(root, go ? "model_reports_test.go" : "src/club-report.mjs");
          const content = go
            ? fs.readFileSync(fixture("go.txt"), "utf8")
            : 'export { modelReports } from "./core/utils/query-sql.mjs";\n';
          fs.writeFileSync(authored, content);
          const runtimeFile = path.join(
            root,
            go ? "internal/analytics/report_models.go" : "src/core/utils/query-sql.mjs",
          );
          fs.unlinkSync(runtimeFile);
          run("upgrade", "--dry-run");
          assert.equal(fs.existsSync(runtimeFile), false);
          run("upgrade", "--allow-dirty");
          run("generate");
          assert.equal(fs.readFileSync(authored, "utf8"), content);
          assert.equal(fs.existsSync(runtimeFile), true);
        }
        let dsn = ":memory:";
        if (db === "postgres") {
          const pg = await require("./fixtures/private-postgres.cjs")(t);
          await pg.sql("CREATE DATABASE kp_report");
          dsn = pg.uri("kp_report");
          t.diagnostic(pg.version);
        }
        if (go) {
          fs.copyFileSync(fixture("sql"), path.join(root, "report-relations.sql"));
          if (db !== "sqlite") fs.copyFileSync(fixture("go.txt"), path.join(root, "model_reports_test.go"));
          const r = spawnSync("go", ["test", "-count=1", "-run", "^TestModelReports$", "."], {
            cwd: root,
            env: { ...process.env, TEST_DRIVER: db === "postgres" ? "pgx" : "sqlite", TEST_DSN: dsn },
            encoding: "utf8",
            timeout: 120000,
          });
          assert.equal(
            r.status,
            0,
            "generated Go report tests failed: " +
              r.stdout.slice(0, 220) +
              r.stderr
                .split("\n")
                .filter((l) => l.includes("undefined:"))
                .slice(0, 2)
                .join(" "),
          );
          return;
        }
        const load = (name) =>
          require(path.join(root, "src/modules", name, "_generated/actions.js")).actionRoutes.native;
        const { modelReports } = require(path.join(root, "src/core/utils/query-sql.mjs"));
        const scope = { tenant: "north", subject: "maker", purpose: "stock", revision: "v1" };
        const grants = ["team:read", "member:read"];
        const teams = { module: load("team"), view: "kp_report_teams", fields: ["teamId", "name"] };
        const members = {
          module: load("member"),
          view: "kp_report_members",
          fields: ["memberId", "name", "team"],
        };
        const reports = modelReports(scope, grants, teams, members);
        assert.throws(() => modelReports(scope, grants.slice(0, 1), teams, members));
        assert.throws(() => modelReports(scope, grants, teams, members, teams));
        assert.throws(() => modelReports(scope, grants, teams, { ...members, view: teams.view }));
        assert.throws(() => modelReports(scope, grants, teams));
        for (const fields of [["teamId", "note"], ["teamId"]])
          assert.throws(() => modelReports(scope, grants, { ...teams, fields }, members));
        teams.module.relations.members.fields[0] = "note";
        teams.fields[1] = "note";
        assert.deepEqual(reports.member.relatedNames(), ["club"]);
        const knex = require("knex")({
          client: db === "postgres" ? "pg" : "better-sqlite3",
          connection: db === "postgres" ? dsn : { filename: dsn },
          useNullAsDefault: true,
          pool: { min: 1, max: 1 },
        });
        t.after(() => knex.destroy());
        for (const stmt of fs.readFileSync(fixture("sql"), "utf8").split(";"))
          if (stmt.trim()) await knex.raw(stmt);
        let queries = 0;
        knex.on("query", () => queries++);
        const parent = reports.member
          .filter({ field: "name", op: "gt", value: "A" })
          .orderBy("memberId")
          .slice(0, 4);
        const rows = await parent.selectRelated(knex, "club");
        assert.equal(queries, 1);
        assert.deepEqual(
          rows.map((r) => r.club),
          [{ teamId: "T1", name: "Alpha" }, null, null, null],
        );
        const related = await reports.team.orderBy("teamId").prefetchRelated(knex, "members");
        assert.equal(queries, 3);
        assert.deepEqual(
          related.map((r) => r.members),
          [[{ memberId: "M1", name: "A" }], []],
        );
        for (const alias of ["members", "other", "constructor", "club.secret"])
          await assert.rejects(parent.selectRelated(knex, alias));
        await assert.rejects(reports.member.prefetchRelated(knex, "club"));
        await assert.rejects(reports.member.values("memberId").selectRelated(knex, "club"));
        await assert.rejects(reports.member.union(reports.member).selectRelated(knex, "club"));
        assert.equal(queries, 3);
        await knex.raw("INSERT INTO teams SELECT * FROM teams WHERE kp_tenant='north' AND \"teamId\"='T1'");
        await assert.rejects(parent.selectRelated(knex, "club"));
      },
    );
