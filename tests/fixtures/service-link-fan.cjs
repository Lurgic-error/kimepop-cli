// Run with KIMEPOP_LINKS_FAN=1 and --test-name-pattern='two publishers'.
// Keep the same module names, payload shape and topic across four owners so
// only the service boundary and the integration identities disambiguate them.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
module.exports = async (t, { makeService, unusedPort, waitFor, linkEnv, principal, sample }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-event-graph-"));
  const apps = [];
  t.after(async () => {
    await Promise.all(apps.map((app) => app.stop()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const [name, runtime] of [
    ["orders", "go"],
    ["reorders", "node"],
    ["billing", "go"],
    ["accounting", "node"],
  ]) {
    let port;
    do port = await unusedPort();
    while (apps.some((app) => app.port === port));
    apps.push(makeService(dir, name, runtime, "order", "invoice", port));
  }
  const services = apps.map(({ name, runtime, port, owns }) => ({
    name,
    runtime,
    port,
    owns,
    database: "sqlite",
  }));
  const publishers = apps.slice(0, 2),
    subscribers = apps.slice(2);
  const links = [];
  for (const publisher of publishers)
    for (const subscriber of subscribers) {
      const link = {
        ...sample.integrations[0],
        id: publisher.name + "-to-" + subscriber.name,
        source: publisher.name,
        target: subscriber.name,
      };
      links.push(link);
      publisher.env[linkEnv(link) + "_ORIGIN"] = subscriber.origin;
      publisher.env[linkEnv(link) + "_TOKEN"] = subscriber.token(
        {
          userId: principal(link),
          principalType: "service",
          permissions: [link.permission],
        },
        "30m",
      );
    }
  for (const app of apps) {
    await app.prepare(services, links);
    const config = (suffix) =>
      JSON.parse(fs.readFileSync(path.join(dir, app.name, "integrations", suffix + ".json"), "utf8"));
    const direction = publishers.includes(app) ? "publish" : "subscribe";
    const owners = links
      .filter((link) => link.source === app.name || link.target === app.name)
      .map((link) => link.id)
      .sort();
    assert.equal(owners.length, 2);
    assert.deepEqual(
      config("contracts")
        .integrations.map((l) => l.id)
        .sort(),
      owners,
    );
    const messages = config("asyncapi").channels["orders.created"][direction].message.oneOf;
    assert.deepEqual(messages.map((m) => m.name).sort(), owners);
    assert.deepEqual(
      config("openapi")
        .paths["/api/v1/invoices"].post.requestBody.content["application/json"].schema.anyOf.map(
          (m) => m.title,
        )
        .sort(),
      owners,
    );
  }
  for (const app of apps) await app.start();
  await Promise.all(
    publishers.map(async (publisher, index) => {
      const submit = (actor) =>
        publisher.request(publisher.route("order"), actor, {
          code: publisher.name,
          count: index,
          privateNote: "never-export",
        });
      assert.equal((await submit()).status, 401);
      assert.equal(
        (await submit(publisher.token({ userId: "viewer", permissions: ["order:read"] }))).status,
        403,
      );
      assert.equal((await publisher.records("order")).length, 0);
      const accepted = await submit(publisher.user);
      assert.equal(accepted.status, 201);
      assert.equal(accepted.delivery, "queued");
    }),
  );
  for (const publisher of publishers) {
    const sent = await waitFor(
      "both acknowledged deliveries at " + publisher.name,
      async () => {
        const { integrations } = await publisher.monitor();
        assert.equal(integrations.length, 2);
        assert.equal(
          integrations.reduce((total, v) => total + v.dead, 0),
          0,
        );
        return integrations.every((v) => v.succeeded === 1 && v.pending === 0) && integrations;
      },
      300,
    );
    assert.deepEqual(
      sent.map((v) => v.id).sort(),
      links
        .filter((l) => l.source === publisher.name)
        .map((l) => l.id)
        .sort(),
    );
    assert.equal((await publisher.records("order")).length, 1);
    assert.equal((await publisher.records("invoice")).length, 0);
  }
  async function readback() {
    for (const subscriber of subscribers) {
      const invoices = await subscriber.records("invoice");
      assert.deepEqual(invoices.map((r) => [r.reference, r.quantity]).sort(), [
        ["ORDERS", 0],
        ["REORDERS", 1],
      ]);
      assert.ok(invoices.every((row) => !Object.hasOwn(row, "privateNote")));
      assert.equal((await subscriber.records("order")).length, 0);
      const { integrations } = await subscriber.monitor();
      assert.equal(integrations.length, 2);
      assert.ok(integrations.every((v) => v.received === 1));
    }
  }
  await readback();
  for (const app of apps) await app.stop();
  for (const app of [...apps].reverse()) await app.start();
  await readback();
  t.diagnostic(
    "4 owner-local contract pairs, 2 committed sources, 4 confirmed deliveries in 2 separate receivers, all read back after restart",
  );
};
