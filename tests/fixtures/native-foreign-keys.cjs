// Only the private loopback cluster created by postgres-comparison.cjs.
// No outside connection string, table, predicate or SQL is accepted.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { isDeepStrictEqual } = require("node:util");
const prepare = require("./postgres-comparison.cjs");

module.exports = async function nativeKeys(t) {
  const previous = process.env.KIMEPOP_INSPECT_POSTGRES;
  process.env.KIMEPOP_INSPECT_POSTGRES = "1";
  t.after(() =>
    previous === undefined
      ? delete process.env.KIMEPOP_INSPECT_POSTGRES
      : (process.env.KIMEPOP_INSPECT_POSTGRES = previous),
  );
  const fixture = await prepare(t, "go");
  const { session, migrate, sql, snapshot, root } = fixture;
  const { revision, design } = session.read();
  const survey = design.modules.find((m) => m.name === "crmSurvey");
  survey.behavior = { ...survey.behavior, storage: "relational" };
  // The inspector cannot migrate a service. Even the normal source-review
  // flow must reject silently switching physical layouts under stored rows.
  await assert.rejects(session.review(revision, design), /existing storage.*migration and backup/i);
  const dir = path.join(root, "internal/modules/crmSurvey");
  const file = path.join(
    dir,
    fs.readdirSync(dir).find((name) => name.endsWith(".spec.json")),
  );
  const authored = JSON.parse(fs.readFileSync(file, "utf8"));
  authored.storage = "relational";
  fs.writeFileSync(file, JSON.stringify(authored, null, 2) + "\n");
  execFileSync(process.env.KIMEPOP_GO, ["generate"], { cwd: root, stdio: "pipe" });
  migrate("create", "native-survey");
  migrate("apply");
  migrate("verify");

  // Establish the actual generator output before introducing deliberate
  // metadata drift. Catalog names never travel through the GUI protocol.
  const keys = await sql(`SELECT c.conname AS name, a.attname AS marker
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
    JOIN pg_attribute f ON f.attrelid=c.conrelid AND f.attnum=c.conkey[2]
    WHERE c.conrelid='public.kp_native_crmsurvey'::regclass AND c.contype='f' AND f.attname='recordId'`);
  assert.equal(keys.length, 1, "one generated foreign key for recordId");
  const [{ name, marker }] = keys;
  assert.match(name, /^kp_native_crmsurvey_[A-Za-z0-9_]+$/);
  assert.match(marker, /^kp_target_[0-9]+$/);
  await sql('ALTER TABLE public.kp_native_crmsurvey RENAME CONSTRAINT "' + name + '" TO fixture_private_key');
  const allow = () => sql("GRANT SELECT ON public.kp_native_crmsurvey TO kp_reader");
  const restrict = () => sql("REVOKE SELECT ON public.kp_native_crmsurvey FROM kp_reader");
  const drop = () => sql("ALTER TABLE public.kp_native_crmsurvey DROP CONSTRAINT fixture_private_key");
  const install = (mode = "normal") => {
    assert.ok(["normal", "cascade", "pending", "other"].includes(mode));
    const column = mode === "other" ? "kp_target_98" : marker;
    const action = mode === "cascade" ? " ON DELETE CASCADE" : mode === "pending" ? " NOT VALID" : "";
    return sql(`ALTER TABLE public.kp_native_crmsurvey ADD CONSTRAINT fixture_private_key
      FOREIGN KEY(${column},"recordId") REFERENCES public.kp_records(module,id)${action}`);
  };
  await allow();
  const unchangedSnapshot = async () => ({
    managed: await snapshot(),
    native: await sql("SELECT * FROM public.kp_native_crmsurvey ORDER BY id"),
    shape: await sql(`SELECT conname,convalidated,pg_get_constraintdef(oid)
      FROM pg_constraint WHERE conrelid='public.kp_native_crmsurvey'::regclass ORDER BY conname`),
  });
  const original = await unchangedSnapshot();
  assert.equal(original.native.length, 2);
  return {
    ...fixture,
    allow,
    restrict,
    drop,
    install,
    marker,
    unchangedSnapshot,
    assertUnchanged: async (before = original) =>
      assert.ok(
        isDeepStrictEqual(await unchangedSnapshot(), before),
        "Reading constraints changed source revisions, native rows, constraints, audit or migration history.",
      ),
  };
};
