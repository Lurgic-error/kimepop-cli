// Source-only operator action. The selected project is never the CLI's
// working directory. Both commands receive the same checked declarations.
const fs = require("node:fs");
const withGoDeclarations = require("./go-declarations");
const path = require("node:path");
const execute = require("node:util").promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const archive = require("./generation-archive");

const taskSignal = Symbol("client export");
const limit = 8 << 20;
const sdk = [
  ".generated.json",
  "CHANGELOG.md",
  "Client.cs",
  "Client.java",
  "Client.kt",
  "Client.swift",
  "README.md",
  "admin/admin.mjs",
  "admin/choices.css",
  "admin/choices.mjs",
  "admin/index.html",
  "client.d.mts",
  "client.dart",
  "client.mjs",
  "client.py",
  "client.test.mjs",
  "client.ts",
  "client_gen.go",
  "manifest.json",
  "query.ts",
  "ui.json",
].map((name) => "sdk/" + name);
const stale = () => new UserError("Regenerate the saved modules and API documentation before exporting.");
const smaller = () =>
  new UserError(
    "Use the Go CLI locally for larger services. Each export is limited to 8 MiB and 4,096 files.",
  );

function available({ root, design, cli, membership, deployment }) {
  return (
    design.runtime === "go" &&
    !deployment &&
    !membership &&
    design.modules.length > 0 &&
    Array.isArray(cli) &&
    cli.length === 1 &&
    !fs.existsSync(path.join(root, "service.json"))
  );
}

function output(cwd, name, max) {
  const file = path.join(cwd, name);
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || fs.realpathSync(file) !== file || !info.size) throw stale();
  if (info.size > max) throw smaller();
  return fs.readFileSync(file);
}

function privateField(field) {
  if (typeof field === "string") return /^(secret|encrypted)(?:\[\])?!?$/.test(field);
  return (
    ["secret", "encrypted"].includes(field?.type) ||
    !!(
      field?.classification ||
      field?.inputOnly ||
      field?.internal ||
      Object.keys(field?.visibleWhen || {}).length
    )
  );
}

// "docs" can refresh a declaration without installing its routes or field
// visibility. Do not let an edited declaration widen the exported contract.
function checkInstalled(files, sources) {
  const { paths } = JSON.parse(files.get("internal/modules/openapi.json").data);
  const remaining = new Set();
  for (const [url, methods] of Object.entries(paths)) {
    for (const [method, op] of Object.entries(methods)) {
      if (op["x-permission"] !== undefined) remaining.add(method + " " + url);
    }
  }
  for (const [key, { spec }] of sources) {
    const code = files.get("internal/modules/" + key + "/module_gen.go")?.data.toString("utf8");
    const model = require("./project").generatedModule(code);
    if (!model || model.Key !== key) throw stale();
    for (const [name, field] of Object.entries(spec.fields || {})) {
      const installed = model.fields?.[name];
      if (!installed || privateField(installed) !== privateField(field)) throw stale();
    }
    for (const route of model.Routes || []) {
      const method = route.Method.toLowerCase();
      const op = paths[route.Path]?.[method];
      if (
        !remaining.delete(method + " " + route.Path) ||
        op?.tags?.[0] !== key ||
        op["x-permission"] !== route.Permission ||
        op.summary !== route.Action
      )
        throw stale();
    }
  }
  if (remaining.size) throw stale();
}

// Keep the contract test kit portable. The full CLI kit additionally writes
// server-side Go tests embedding the service's complete private model.
function collect(cwd, kind) {
  const entries = [];
  const add = (name) => {
    const data = output(cwd, name, remaining);
    remaining -= data.length;
    entries.push(archive.entry(name, data));
    return data;
  };
  let remaining = limit;
  if (kind === "sdk") {
    for (const name of sdk) add(name);
  } else {
    const { item } = JSON.parse(add("testing/postman.json"));
    if (!Array.isArray(item) || !item.length) throw stale();
    if (item.length > 4093) throw smaller();
    add("testing/k6.js");
    add("testing/bruno/bruno.json");
    for (const { name } of item) {
      if (typeof name !== "string" || !/^[A-Za-z][a-zA-Z0-9]*$/.test(name)) throw stale();
      add("testing/bruno/" + name + ".bru");
    }
  }
  return entries;
}

async function prepare({ root, cli, design, revision }, request) {
  const kind = request.kind;
  if (
    !["sdk", "testkit"].includes(kind) ||
    Object.keys(request).some(
      (key) => !["action", "kind", "archiveScope", "revision", "consoleOrigin"].includes(key),
    )
  )
    throw new UserError("Choose the client SDK or contract test kit for this service.");
  if (!/^[a-z][a-z0-9-]{0,62}$/i.test(design.name)) throw stale();
  const timeout = AbortSignal.timeout(45000);
  const signal = request[taskSignal] ? AbortSignal.any([timeout, request[taskSignal]]) : timeout;
  const { files, sources } = require("./project").checkedSnapshot(root, revision);
  try {
    return await withGoDeclarations({ root, cli, files, sources, signal }, async (binary, options) => {
      const { cwd } = options;
      await execute(binary, ["docs"], options);
      for (const name of ["docs/API.md", "internal/modules/openapi.json"]) {
        if (!files.get(name)?.data.equals(output(cwd, name, limit))) throw stale();
      }
      checkInstalled(files, sources);
      await execute(binary, kind === "sdk" ? ["sdk"] : ["testkit"], options);
      const entries = collect(cwd, kind);
      const zip = await archive.assemble([{ prefix: "", entries }], {}, signal);
      if (zip.length > limit) throw smaller();
      return {
        kind,
        revision,
        filename: design.name + "-" + kind + ".zip",
        files: entries.length,
        bytes: zip.length,
        bundle: zip.toString("base64"),
      };
    });
  } catch (error) {
    if (error instanceof UserError) throw error;
    // Subprocess errors include local paths, source excerpts and CLI output.
    throw new UserError("Could not prepare the client. Check the Go CLI and regenerate the saved service.");
  }
}

module.exports = { available, prepare, taskSignal };
