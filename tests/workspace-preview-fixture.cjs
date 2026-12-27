const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const linked = require("./workspace-links-fixture.cjs");
const { staticNodeSpec } = require("../gui/source-inspector");

// Synthetic content that must never be reflected into the review. Intentionally
// absent from the sensitive-word list, so a regex-only source preview fails.
const marker = "sealedFixtureNarrative9448";
const field = (i) => "line" + String(i).padStart(3, "0");
const files = {
  orders: "services/orders/src/modules/order/_generated/schema.js",
  invoicing: "services/invoicing/internal/modules/invoice/module_gen.go",
  document: "services/orders/src/modules/order/_generated/order.swagger.js",
};
const userFile = {
  orders: "services/orders/src/modules/order/use-cases/createOrder.js",
  invoicing: "services/invoicing/internal/modules/invoice/hooks.go",
};

async function setup(t, receiver = "go", count = 97) {
  const app = await linked(t, receiver);
  const file = (rel) => path.join(app.root, rel);
  const services = receiver === "go" ? ["orders", "invoicing"] : ["orders"];
  const edit = (owner, update) => {
    const go = owner === "invoicing";
    const spec = file(
      go
        ? "services/invoicing/internal/modules/invoice/invoice.spec.json"
        : "services/orders/src/modules/order/order.spec.js",
    );
    const raw = fs.readFileSync(spec, "utf8");
    const { json, prefix } = go ? { json: raw, prefix: "" } : staticNodeSpec(raw);
    const body = JSON.parse(json);
    update(body);
    fs.writeFileSync(spec, prefix + JSON.stringify(body, null, 2) + (go ? "\n" : ";\n"));
  };
  for (const owner of services) {
    edit(owner, (spec) => {
      for (let i = 0; i < count; i++) spec.fields[field(i)] = { type: "string" };
    });
    fs.appendFileSync(file(userFile[owner]), "\n// " + marker + "\n");
    fs.appendFileSync(file(files[owner]), "\n// " + marker + "\n");
  }
  fs.appendFileSync(file(files.document), "\n// " + marker + "\n" + " ".repeat((1 << 20) + 1));
  const snapshot = () => {
    const hash = createHash("sha256");
    for (const name of fs.readdirSync(app.root, { recursive: true }).sort()) {
      const info = fs.lstatSync(file(name));
      hash.update(name).update(String(info.mode));
      if (info.isFile()) hash.update(fs.readFileSync(file(name)));
    }
    return hash.digest("hex");
  };
  const review = async (selection = services) => {
    const { revision, selectionScope } = await app.call("read");
    const input = { task: "workspace", revision, design: { operation: "regenerate", selection } };
    const state = snapshot();
    const plan = await app.request("/review", input);
    assert.equal(snapshot(), state, "A preview must leave the selected checkout byte-identical");
    return { plan, revision, selectionScope };
  };
  return { ...app, file, edit, snapshot, review, services, count };
}
module.exports = { setup, marker, field, files, userFile };
