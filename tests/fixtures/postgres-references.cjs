// A private loopback database and two synthetic modules. Physical records in
// Node have different IDs from the IDs referenced by service clients.
const prepare = require("./postgres-comparison.cjs");

module.exports = async function setup(t, runtime) {
  const previous = process.env.KIMEPOP_INSPECT_POSTGRES;
  process.env.KIMEPOP_INSPECT_POSTGRES = "1";
  t.after(() => previous === undefined ? delete process.env.KIMEPOP_INSPECT_POSTGRES : process.env.KIMEPOP_INSPECT_POSTGRES = previous);
  const fixture = await prepare(t, runtime);
  const go = runtime === "go";
  const { sql } = fixture;
  const table = go ? "kp_records" : "kp_documents";
  const valid = "public-link-fixture";
  const missing = "physical-only-fixture";
  const addTarget = (key) => sql(go
    ? "INSERT INTO kp_records(module,id,version,data) VALUES('crmRecord',$1,1,$2)"
    : "INSERT INTO kp_documents(collection,record,payload) VALUES('crmRecord',$1,$2)",
    [key, JSON.stringify({ crmRecordId:valid, label:"fixtureName", version:1 })]);
  const link = (name, value) => sql(go
    ? "UPDATE kp_records SET data=jsonb_set(data,'{recordId}',$1::jsonb) WHERE module='crmSurvey' AND id=$2"
    : "UPDATE kp_documents SET payload=jsonb_set(payload::jsonb,'{recordId}',$1::jsonb)::text WHERE collection='crmSurvey' AND record=$2",
    [JSON.stringify(value), name]);
  const volume = (module) => sql(go
    ? "INSERT INTO kp_records(module,id,version,data) SELECT $1,'overflow-'||n,1,'{}' FROM generate_series(1,5001) n"
    : "INSERT INTO kp_documents(collection,record,payload) SELECT $1,'overflow-'||n,'{}' FROM generate_series(1,5001) n",
    [module]);
  const resetVolume = () => sql(go
    ? "DELETE FROM kp_records WHERE module IN ('crmSurvey','crmRecord') AND id LIKE 'overflow-%'"
    : "DELETE FROM kp_documents WHERE collection IN ('crmSurvey','crmRecord') AND record LIKE 'overflow-%'");
  await addTarget(go ? valid : missing);
  await link("first",valid);
  return { ...fixture, addTarget, link, volume, resetVolume, valid, missing, table };
};
