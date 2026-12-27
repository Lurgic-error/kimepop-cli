const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { isDeepStrictEqual: equal } = require("node:util");
const { UserError, resolveProject } = require("../utils/project");
const { generatedBanner } = require("../utils/fs");
const { sourceFiles } = require("../gui/project");
const { commit, put } = require("../gui/source-files");
const { inspectSnapshot } = require("./inspect");
const { routes: declaredRoutes } = require("./inspectPermissions");
const { generateSwagger } = require("../generators/swagger");
const { generatePermissions } = require("../generators/permissions");
const { generateActionRegistry } = require("../generators/actionRegistry");
const { configureOpenAPI } = require("../templates/core/utils/openapi");

const api = "docs/_generated/openapi.json";
const guide = "docs/_generated/API.md";
const targets = [api, guide];
const normalize = (text) => text?.replaceAll("\r\n", "\n");
const source = (files, name) => normalize(files.get(name)?.data.toString());
const entry = (text) => ({ data: Buffer.from(text), mode: 0o600 });
const template = (file) => fs.readFileSync(path.join(__dirname, "../templates", file), "utf8");

function apiPrefix(root) {
  // Follow generated config precedence without evaluating application code
  // or passing the service's settings to the documentation process.
  let prefix = process.env.API_PREFIX;
  if (
    prefix === undefined &&
    process.env.KIMEPOP_TENANT_MODE === undefined &&
    process.env.OIDC_DISCOVERY !== "true"
  ) {
    const file = path.join(root, ".env");
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (info) {
      if (!info.isFile() || info.nlink !== 1 || info.size > 1 << 20)
        throw new UserError("Check the local .env before exporting documentation.");
      prefix = require("dotenv").parse(fs.readFileSync(file)).API_PREFIX;
    }
  }
  prefix ||= "/api/v1";
  try {
    configureOpenAPI({ paths: {} }, prefix);
  } catch {
    throw new UserError("API_PREFIX must be a local path outside /docs.");
  }
  return prefix;
}

// These two files form a single generated unit. Never adopt an existing
// hand-written guide or silently replace edits to either file.
function banner(json, body) {
  const digest = createHash("sha256").update(json).update("\0").update(body).digest("hex");
  return "<!-- kimepop docs · generated pair · " + digest + " -->\n";
}

function checkOutputs(root, files) {
  const json = files.get(api)?.data;
  const markdown = files.get(guide)?.data.toString();
  if (!json && markdown === undefined) return;
  if (json && markdown) {
    const body = markdown.slice(markdown.indexOf("\n") + 1);
    if (
      markdown === banner(json, body) + body &&
      targets.every((name) => fs.lstatSync(path.join(root, name)).nlink === 1)
    )
      return;
  }
  throw new UserError(
    "Preserve the edited or incomplete documentation pair. Move both outputs aside before rebuilding.",
  );
}

function projectDocs(project, files, prefix, checkModule) {
  let snapshot;
  try {
    snapshot = inspectSnapshot(project, files, true);
  } catch {
    throw new UserError("Check this project's static module declarations, references and route mounts.");
  }
  const { info, modules } = snapshot;
  if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(info.project))
    throw new UserError("Use a valid generated service name.");
  const stage = new Map();
  const loader = "src/docs/index.js";
  for (const name of [
    loader,
    "src/docs/swagger.config.js",
    "src/docs/swagger.schemas.js",
    "src/docs/swagger.responses.js",
    "src/core/utils/openapi.js",
  ]) {
    const actual = source(files, name);
    const original = name.startsWith("src/docs/")
      ? template("project/" + name + ".ejs")
      : template(name.slice(4));
    const expected = normalize(original).replaceAll("<%= projectName %>", info.project);
    if (actual !== expected)
      throw new UserError(
        "Review the service's documentation loader (" + name + "). Check kimepop upgrade --dry-run first.",
      );
    stage.set(name, entry(expected));
  }
  const rows = [];
  const annotations = new Set(["src/docs/_generated/actor.swagger.js"]);
  if (info.iam) annotations.add("src/modules/auth/docs/auth.swagger.js");
  for (const [key, spec] of modules) {
    const dir = "src/modules/" + key + "/";
    const base = spec.naming.camelSingular;
    const banner = generatedBanner("js", base + ".spec.js");
    checkModule?.(spec, dir, banner);
    const stale = () =>
      new UserError(
        "The generated API for " + key + " is stale. Review kimepop generate " + key + " before exporting.",
      );
    const annotation = base + ".swagger.js";
    // generate updates this literal only in unedited scaffolds. A developer
    // can change the mount independently of the spec and its annotations.
    const index = source(files, dir + "index.js") || "";
    const mounts = [...index.matchAll(/^[ \t]*basePath:\s*"([^"\r\n]+)",[ \t]*$/gm)];
    if (mounts.length !== 1 || mounts[0][1] !== spec.basePath)
      throw new UserError(
        "Check the generated route mount in " + dir + "index.js against the module declaration.",
      );
    for (const [file, render] of [
      [annotation, generateSwagger],
      ["permissions.js", generatePermissions],
      ["actions.js", generateActionRegistry],
    ]) {
      if (source(files, dir + "_generated/" + file) !== normalize(banner + render(spec))) throw stale();
    }
    annotations.add(dir + "_generated/" + annotation);
    for (const route of declaredRoutes(spec)) {
      rows.push({ ...route, path: route.path.replace(/^\/api\/v1(?=\/|$)/, prefix), module: key });
    }
  }
  for (const name of files.keys())
    if (name.startsWith("src/") && name.endsWith(".swagger.js") && !annotations.has(name))
      throw new UserError(
        "Review additional Swagger annotations against the running service before exporting.",
      );
  for (const name of annotations) {
    if (!files.has(name))
      throw new UserError("Missing Swagger annotations. Review the generated project before exporting.");
    stage.set(name, files.get(name));
  }
  return { stage, loader, info, rows, prefix };
}

function stageDocs(dir, { stage, loader, prefix }, parser) {
  const code = source(stage, loader).replace(
    'require("swagger-jsdoc")',
    () => "require(" + JSON.stringify(parser) + ")",
  );
  stage.set(loader, entry(code));
  for (const [name, file] of stage) put(dir, name, file);
  return {
    args: [
      "--max-old-space-size=384",
      "-e",
      'process.stdout.write(JSON.stringify(require("./src/docs").swaggerSpec))',
    ],
    options: { cwd: dir, env: { API_PREFIX: prefix }, timeout: 30000 },
  };
}

function assemble(root, plan) {
  // Only the trusted service's installed parser executes. The staging
  // directory contains the verified stock loader, helper and annotation
  // comments. No application imports, database credentials or npm hooks.
  const moduleDir = path.join(root, "node_modules/swagger-jsdoc");
  const parser = path.join(moduleDir, "index.js");
  try {
    if (
      !fs.lstatSync(path.dirname(moduleDir)).isDirectory() ||
      !fs.lstatSync(moduleDir).isDirectory() ||
      !fs.lstatSync(parser).isFile()
    )
      throw Error();
    const pkg = JSON.parse(fs.readFileSync(path.join(moduleDir, "package.json"), "utf8"));
    if (
      pkg.name !== "swagger-jsdoc" ||
      pkg.version !== "6.3.0" ||
      require.resolve("swagger-jsdoc", { paths: [path.join(root, "src/docs")] }) !== fs.realpathSync(parser)
    )
      throw Error();
  } catch {
    throw new UserError(
      "Install the generated service's pinned swagger-jsdoc dependency locally (npm ci with a lockfile).",
    );
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-docs-"));
  try {
    const { args, options } = stageDocs(dir, plan, parser);
    const child = spawnSync(process.execPath, args, { ...options, maxBuffer: 16 << 20 });
    if (child.status !== 0 || child.stderr.length) throw Error();
    return JSON.parse(child.stdout);
  } catch {
    throw new UserError(
      "Could not assemble the service OpenAPI. Check the installed dependencies and annotations.",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function format({ info, prefix, rows }, document) {
  const mismatch = () =>
    new UserError(
      "OpenAPI and the declared service routes or grants disagree. Check kimepop routes and kimepop doctor.",
    );
  if (
    document?.openapi !== "3.0.3" ||
    document.info?.title !== info.project + " API" ||
    document.servers?.length !== 1 ||
    document.servers[0].url !== "/" ||
    !document.paths ||
    document.components?.securitySchemes?.bearerAuth?.scheme !== "bearer"
  )
    throw mismatch();
  const routes = new Map(rows.map((row) => [row.method + " " + row.path, row]));
  if (routes.size !== rows.length) throw mismatch();
  const lines = [
    "# " + info.project + " API",
    "",
    "[OpenAPI](openapi.json) · Service prefix `" + prefix + "`",
    "",
    "These are declared permissions. Runtime identity, record policies and custom hooks can further restrict access.",
    "",
  ];
  if (rows.length)
    lines.push(
      "| Method | Route | Module | Operation | Declared permission |",
      "| --- | --- | --- | --- | --- |",
    );
  const extra = [];
  for (const [url, item] of Object.entries(document.paths)) {
    for (const [name, op] of Object.entries(item)) {
      if (!["get", "post", "put", "patch", "delete", "head", "options", "trace"].includes(name)) continue;
      const method = name.toUpperCase();
      const key = method + " " + url;
      const route = routes.get(key);
      if (!route) {
        if (!info.iam || !url.startsWith(prefix + "/auth/")) throw mismatch();
        extra.push("- `" + key + "`");
        continue;
      }
      if (!op.operationId || !equal(op.security, [{ bearerAuth: [] }])) throw mismatch();
      lines.push(
        "| " +
          method +
          " | `" +
          url +
          "` | `" +
          route.module +
          "` | `" +
          op.operationId +
          "` | `" +
          route.required.join(" + ") +
          "` |",
      );
      routes.delete(key);
    }
  }
  if (routes.size) throw mismatch();
  if (extra.length)
    lines.push(
      "",
      "## Authentication",
      "",
      "See the OpenAPI document for each operation's credential requirements.",
      "",
      ...extra,
    );
  const json = JSON.stringify(document, null, 2) + "\n";
  const body = lines.join("\n") + "\n";
  return new Map([
    [api, entry(json)],
    [guide, entry(banner(json, body) + body)],
  ]);
}

function build(mode) {
  try {
    const project = resolveProject();
    const { root } = project;
    const files = sourceFiles(root);
    if (mode !== "compare") checkOutputs(root, files);
    const prefix = apiPrefix(root);
    const plan = projectDocs(project, files, prefix);
    const label = plan.rows.length + " declared module routes under " + prefix + "\n" + targets.join("\n");
    if (mode === "preview") {
      console.log("Preview only. OpenAPI assembly runs on export.\n" + label);
      return;
    }
    const contract = assemble(root, plan);
    const docs = format(plan, contract);
    if (apiPrefix(root) !== prefix || !equal(files, sourceFiles(root)))
      throw new UserError(
        "The service changed during documentation export. Review the source and try again.",
      );
    // A comparison needs the current service contract, never a previously
    // exported file. Leave both the export and its backups untouched.
    if (mode === "compare") return contract;
    const charge = require("../gui/source-budget")();
    for (const [name, file] of new Map([...files, ...docs])) charge(file.data.length, name);
    const changes = [...docs]
      .map(([rel, next]) => ({ rel, next, old: files.get(rel) }))
      .filter((change) => !change.old?.data.equals(change.next.data));
    if (changes.length) commit(root, randomUUID(), changes);
    console.log((changes.length ? "Exported " : "Unchanged. ") + label);
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError("Check the generated service and documentation files before exporting.");
  }
}

module.exports = ({ dryRun }) => build(dryRun ? "preview" : "export");
module.exports.currentOpenAPI = () => build("compare");
module.exports.forDownload = { projectDocs, stageDocs, format };
