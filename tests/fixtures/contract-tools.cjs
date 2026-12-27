const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { unzipSync } = require("fflate");
const { go } = require("./client-export.cjs");
const text = (value) => (typeof value === "string" ? value : JSON.stringify(value));
const encode = (value) => Buffer.from(text(value)).toString("base64");
const shape = { type: "object", required: ["count"], properties: { count: { type: "integer", minimum: 1 } } };
function api(name) {
  return {
    openapi: "3.1.0",
    info: { title: "Example", version: "1.0.0" },
    components: {
      securitySchemes: { access: { type: "http", scheme: "bearer" } },
      schemas: { Entry: shape },
    },
    security: [{ access: [] }],
    paths: {
      ["/" + name]: {
        get: {
          operationId: "list" + name,
          "x-permission": name + ":read",
          responses: {
            200: {
              description: "OK",
              content: { "application/json": { schema: { $ref: "#/components/schemas/Entry" } } },
            },
          },
        },
      },
    },
  };
}
const events = {
  asyncapi: "2.6.0",
  info: { title: "Lifecycle", version: "1.0.0" },
  channels: {
    "assignments.completed": { publish: { operationId: "completed", message: { payload: shape } } },
  },
};
function reference(f) {
  const cwd = path.join(f.dir, "trusted-reference");
  fs.mkdirSync(cwd);
  for (const [name, doc] of Object.entries({ left: api("stocks"), right: api("orders"), events }))
    fs.writeFileSync(path.join(cwd, name + ".json"), text(doc));
  for (const name of ["left", "events"]) f.run(cwd, "contract", "generate", name + ".json", name);
  const merge = execFileSync(go, ["contract", "merge", "left.json", "right.json"], { cwd });
  fs.writeFileSync(path.join(cwd, "both.json"), merge);
  const diff = execFileSync(go, ["contract", "diff", "left.json", "both.json"], {
    cwd,
    encoding: "utf8",
  }).trim();
  assert.equal(diff, "compatible paths");
  const verify = (bytes, kind) => {
    assert.ok(!bytes.includes(process.env.JWT_SECRET));
    if (kind === "merge") {
      assert.ok(bytes.equals(merge), "Merged contract must match the trusted CLI byte for byte");
      return;
    }
    const files = unzipSync(bytes),
      expected = fs.readdirSync(path.join(cwd, kind)).sort();
    assert.equal(expected.length, 5);
    assert.deepEqual(Object.keys(files).sort(), expected);
    for (const name of expected) {
      const data = Buffer.from(files[name]);
      assert.ok(data.equals(fs.readFileSync(path.join(cwd, kind, name))), "CLI match for " + name);
      assert.ok(!data.includes(process.env.JWT_SECRET));
      assert.doesNotMatch(
        data.toString(),
        /sealedMemo|staffMemo|ticket:readPrivate|outside-client-contract|local-file-do-not-export/,
      );
    }
    const generated = Buffer.from(files["contracts_gen.go"]).toString();
    if (kind === "left") {
      assert.match(generated, /ListstocksPermission = "stocks:read"/);
      assert.match(generated, /ListstocksSecurity = "bearer"/);
    } else assert.match(generated, /CompletedConsumer interface/);
  };
  return { verify, merge: JSON.parse(merge), cwd };
}
module.exports = { api, events, reference, text, encode };
