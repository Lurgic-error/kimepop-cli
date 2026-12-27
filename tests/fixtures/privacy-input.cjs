const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./privacy-inventory.cjs");

const url = "/source/privacy";
const samples = Array.from({ length: 7 }, (_, id) => ({
  member: "sample-" + (id === 6 ? 0 : id),
  district: id === 5 ? "south" : "north",
  active: id !== 5,
  memo: id ? "approved" : "sample@example.invalid",
}));
const register = [
  {
    owner: "analytics",
    purpose: "trend",
    basis: "consent",
    subjects: ["members"],
    recipients: ["staff"],
    retentionDays: 60,
    fields: ["member", "district", "active", "memo"],
  },
];
const encode = (data) => Buffer.from(JSON.stringify(data)).toString("base64");

async function service(t) {
  const ctx = await fixture(t, "go");
  const { root, run, gui } = ctx;
  run("m", "survey", "-f", "member:string!,district:string,active:boolean,memo:string");
  const specPath = path.join(root, "internal/modules/survey/survey.spec.json");
  const spec = JSON.parse(fs.readFileSync(specPath, "utf8"));
  spec.fields.district = { type: "enum", values: ["north", "south"] };
  fs.writeFileSync(specPath, JSON.stringify(spec) + "\n");
  const { revision } = await gui.request("/project");
  const operation = (action, data = samples, extra = {}) => ({
    action,
    revision,
    module: "survey",
    input: encode(data),
    approved: true,
    ...extra,
  });
  const compare = (action, data, ...args) => {
    const input = path.join(path.dirname(root), "approved.json");
    fs.writeFileSync(input, JSON.stringify(data), { mode: 0o600 });
    return JSON.parse(run("privacy", action, "survey", "--input", input, ...args));
  };
  return { ...ctx, revision, operation, compare };
}

module.exports = { service, samples, register, encode, url };
