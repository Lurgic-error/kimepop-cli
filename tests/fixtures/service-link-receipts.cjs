// KIMEPOP_LINKS_RECEIPT=1 node --test --test-name-pattern='typed REST receipts' tests/service-links-live.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

module.exports = async (t, { makeService, unusedPort, linkEnv, principal, sample, run }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-receipts-"));
  const apps = [];
  t.after(async () => {
    await Promise.all(apps.map((app) => app.stop()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const [name, runtime] of [
    ["shop", "node"],
    ["billing", "go"],
    ["invoicing", "node"],
  ]) {
    let port;
    do port = await unusedPort();
    while (apps.some((app) => app.port === port));
    apps.push(makeService(dir, name, runtime, "order", "invoice", port));
  }
  const [shop, billing, invoicing] = apps;
  const services = apps.map(({ name, runtime, port, owns }) => ({
    name,
    runtime,
    port,
    owns,
    database: "sqlite",
  }));
  const pairs = [
    [shop, billing],
    [shop, invoicing],
    [billing, invoicing],
  ];
  const links = pairs.map(([source, target]) => {
    const link = {
      ...sample.integrations[0],
      protocol: "rest",
      topic: "",
      timeoutMs: 10000,
      id: source.name + "-" + target.name,
      source: source.name,
      target: target.name,
      receiptField: target.name + "Confirmation",
    };
    source.env[linkEnv(link) + "_ORIGIN"] = target.origin;
    source.env[linkEnv(link) + "_TOKEN"] = target.token(
      {
        userId: principal(link),
        principalType: "service",
        permissions: [link.permission],
      },
      "30m",
    );
    return link;
  });
  for (const app of apps) await app.prepare(services, links);
  for (const app of apps) await app.start();

  // Exercise the published functions in the generated projects. Use an isolated
  // child per caller so service credentials never pass through this process's env.
  fs.writeFileSync(
    path.join(dir, "shop", "verify.cjs"),
    `
const assert = require("node:assert/strict");
const client = require("./integrations/client");
(async () => {
  const target = process.argv[2];
  const send = client["send_shop_" + target];
  const id = "test_" + target + "_delivery_001";
  const payload = {reference: "from-shop", quantity: 0};
  const duplicate = process.argv[3]==="replay";
  if (process.argv[3]==="denied") {
    await assert.rejects(send(id,payload), {status:403});
    return;
  }
  const confirmation=await send(id,payload);
  assert.deepEqual(confirmation, { [target+"Confirmation"]:id, duplicate, status:duplicate?200:201 });
  await assert.rejects(send(id,{reference:"different"}), {status:409});
})().catch(()=>{process.exitCode=1});
`,
  );
  fs.writeFileSync(
    path.join(dir, "billing", "integrations", "verify_test.go"),
    `
package integrations
import ("context";"testing";"os";"encoding/json";"strings")
func TestReceiptCall(t *testing.T) {
  id:="test_billing_delivery_001"
  var sender Sender_billing_invoicing = ServiceClient{}
  got,err:=sender.Send_billing_invoicing(context.Background(),id,Payload_billing_invoicing{Reference:"from-billing"})
  if os.Getenv("EXPECT")=="denied" { if err==nil||got.Status!=403 { t.Fatal("expected denial") }; return }
  duplicate:=os.Getenv("EXPECT")=="replay"
  status:=201
  if duplicate {status=200}
  if err!=nil||got.ID!=id||got.Status!=status||got.Duplicate!=duplicate { t.Fatal("unexpected receipt") }
  b,_:=json.Marshal(got)
  if !strings.Contains(string(b), "invoicingConfirmation") { t.Fatal("wrong receipt name") }
  if _,err:=Send_billing_invoicing(context.Background(),id,Payload_billing_invoicing{Reference:"different"});err==nil {t.Fatal("changed payload accepted")}
}
`,
  );
  function send(i, expect) {
    const [from, to] = pairs[i];
    const link = links[i],
      env = { ...from.env, EXPECT: expect };
    if (expect === "denied")
      env[linkEnv(link) + "_TOKEN"] = to.token({
        userId: principal(link),
        principalType: "service",
        permissions: ["invoice:read"],
      });
    const cwd = path.join(dir, from.name);
    if (from === shop) run(cwd, env, process.execPath, "verify.cjs", to.name, expect);
    else run(cwd, env, "go", "test", "-count=1", "-run", "^TestReceiptCall$", "./integrations");
  }
  for (const i of pairs.keys()) send(i, "denied");
  for (const app of apps) assert.equal((await app.records(app.target)).length, 0);
  for (const i of pairs.keys()) send(i, "first");
  for (const app of apps) await app.stop();
  for (const app of apps) await app.start();
  for (const i of pairs.keys()) send(i, "replay");
  for (const app of apps) {
    const rows = await app.records(app.target);
    const expected = pairs.filter(([, to]) => to === app).map(([from]) => "from-" + from.name);
    assert.deepEqual(rows.map((row) => row.reference).sort(), expected.sort());
  }
  t.diagnostic(
    "Three generated client pairs. Wrong role denied, 201 once, changed payload rejected, duplicate 200 after restart, three rows read back.",
  );
};
