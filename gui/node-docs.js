// Generate a download from checked saved declarations. Unlike the local CLI,
// the operator console must never run a dependency from the selected project.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify, isDeepStrictEqual } = require("node:util");
const execute = promisify(require("node:child_process").execFile);
const { UserError, resolveProject } = require("../utils/project");
const { generatedBanner } = require("../utils/fs");
const { normalizeField } = require("../utils/spec");
const { generateActorSwagger } = require("../generators/actorSnapshot");
const { generateSchema } = require("../generators/schema");
const { projectDocs, stageDocs, format } = require("../commands/docs").forDownload;
const { publicDefinition } = require("./source-inspector");
const { publicName } = require("./web/public-field-name.mjs");
const { taskSignal } = require("./client-export");
const archive = require("./generation-archive");

const limit = 8 << 20;
class ExportError extends UserError {}
const smaller = () =>
  new ExportError(
    "Use kimepop docs locally for larger services. The console accepts up to 512 modules and 8 MiB of documentation.",
  );
const protectedSource = () =>
  new ExportError(
    "This ZIP requires public modules, standard actor fields and generated examples. Review custom or protected declarations locally.",
  );
const stale = () =>
  new ExportError(
    "Check the standard API documentation files. Review kimepop upgrade --dry-run and regenerate the saved service.",
  );

function parserPath(root) {
  const parser = require.resolve("swagger-jsdoc");
  // Only an installed dependency of this console. Ignore NODE_PATH, the
  // selected project's own dependencies and symlinks out of the package.
  if (
    !module.paths.some((dir) => path.join(dir, "swagger-jsdoc/index.js") === parser) ||
    parser.startsWith(root + path.sep) ||
    fs.realpathSync(parser) !== parser
  )
    throw Error();
  const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(parser), "package.json"), "utf8"));
  if (pkg.name !== "swagger-jsdoc" || pkg.version !== "6.3.0") throw Error();
  return parser;
}

function checkFields(fields, depth = 0) {
  if (depth > 8) throw protectedSource();
  for (const [name, field] of Object.entries(fields)) {
    if (!publicName(name)) throw protectedSource();
    if (typeof field === "string") continue;
    if (field.description || field.inList === false || field.internal || field.inputOnly)
      throw protectedSource();
    if (field.properties) checkFields(field.properties, depth + 1);
    // Serialized stock examples may themselves contain a URL. Verify each
    // value independently before omitting it from the source privacy check.
    if (Object.hasOwn(field, "example")) {
      const expected = normalizeField(name, { ...field, example: undefined }, depth).example;
      if (!isDeepStrictEqual(expected, field.example)) throw protectedSource();
      delete field.example;
    }
  }
}

function checkedPlan(root, revision, design, prefix) {
  const { files, sources } = require("./project").checkedSnapshot(root, revision);
  if (sources.size > 512) throw smaller();
  if (!sources.size || sources.size !== design.modules.length) throw stale();
  let remaining = limit;
  for (const [name, file] of files) {
    if ((name.endsWith(".spec.js") || name.endsWith(".swagger.js")) && (remaining -= file.data.length) < 0)
      throw smaller();
  }
  for (const [name, { rel, spec }] of sources) {
    if (!name.split("/").every(publicName) || spec.domain === "iam" || spec.iam) throw protectedSource();
    const copy = structuredClone(spec);
    checkFields(copy.fields);
    for (const action of Object.values(copy.customActions || {})) {
      if (action.input) checkFields(action.input);
      if (action.output) checkFields(action.output);
    }
    if (!publicDefinition(rel, "module.exports = " + JSON.stringify(copy) + ";")) throw protectedSource();
  }
  const original = (name) => files.get(name)?.data.toString().replaceAll("\r\n", "\n");
  if (
    original("src/docs/_generated/actor.swagger.js") !==
    generatedBanner("js", "kimepop.config.js") + generateActorSwagger()
  )
    throw protectedSource();
  const project = resolveProject(root);
  if (project.root !== root) throw stale();
  const plan = projectDocs(project, files, prefix, (spec, dir, banner) => {
    if (spec.description !== "Manages the lifecycle of " + spec.naming.camelPlural + " in the system.")
      throw protectedSource();
    // A changed spec and Swagger annotation cannot relax an installed policy.
    if (original(dir + "_generated/schema.js") !== banner + generateSchema(spec)) throw stale();
  });
  if (plan.info.project !== design.name || plan.info.iam) throw stale();
  return plan;
}

async function prepare({ root, design, revision, prefix }, request) {
  const timeout = AbortSignal.timeout(45000);
  const signal = request[taskSignal] ? AbortSignal.any([timeout, request[taskSignal]]) : timeout;
  if (signal.aborted) throw new ExportError("Documentation export canceled.");
  let plan;
  try {
    plan = checkedPlan(root, revision, design, prefix);
  } catch (error) {
    // CLI diagnostics may contain a module path or an authored literal.
    if (error instanceof ExportError) throw error;
    throw stale();
  }
  let dir;
  try {
    signal.throwIfAborted();
    const parser = parserPath(root);
    const parent = fs.realpathSync(os.tmpdir());
    if (parent === root || parent.startsWith(root + path.sep)) throw Error();
    dir = fs.mkdtempSync(path.join(parent, "kp-reference-"));
    const { args, options } = stageDocs(dir, plan, parser);
    const { stdout, stderr } = await execute(process.execPath, args, {
      ...options,
      maxBuffer: limit,
      killSignal: "SIGKILL",
      signal,
    });
    if (stderr) throw Error();
    const docs = format(plan, JSON.parse(stdout));
    let remaining = limit;
    const entries = [];
    for (const [name, { data }] of docs) {
      if ((remaining -= data.length) < 0) throw smaller();
      entries.push(archive.entry(name, data));
    }
    const zip = await archive.assemble([{ prefix: "", entries }], {}, signal);
    if (zip.length > limit) throw smaller();
    return {
      kind: "docs",
      revision,
      prefix,
      filename: design.name + "-docs.zip",
      files: entries.length,
      bytes: zip.length,
      bundle: zip.toString("base64"),
    };
  } catch (error) {
    if (error instanceof ExportError) throw error;
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw smaller();
    throw new UserError(
      "Could not prepare the documentation ZIP. Check the console installation and saved service.",
    );
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { prepare };
