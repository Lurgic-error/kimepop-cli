const fs = require("node:fs");
const path = require("node:path");
const { hashContent, readState } = require("../utils/state");
const { apply: applyFileChanges } = require("./upgradeIam");

const files = ["swagger.css", "swagger-interactions.js", "explorer.css", "explorer.js"].map((name) => "src/docs/" + name);
const entry = ["src/docs/index.js", "src/docs/swagger.config.js"];
const app = "src/app.js";
// Original generated Dockerfile, including its status-only /health probe.
const legacyDocker = "8f0a000965ef0b9c8f95d1a1d2280f1e532976695270deca8803dce048975391";
const lineEndings = (text) => text.replaceAll("\r\n", "\n");
const template = (file) => fs.readFileSync(path.join(__dirname, "../templates/project", file), "utf8");
const manual = (file) => ({ status: "manual", file });

// The older server URL codemod writes its loader files in place. Check them
// before that step too, so a link can never redirect its writes.
function unsafePath(root) {
  const stat = (file) => fs.lstatSync(path.join(root, file), { throwIfNoEntry: false });
  for (const file of ["src", "src/docs"]) {
    if (!stat(file)?.isDirectory()) return file;
  }
  for (const file of [app, ...entry, ...files]) {
    const info = stat(file);
    if (info && (!info.isFile() || info.nlink > 1 || info.size > 1024 * 1024)) return file;
  }
  return null;
}

// Only an entire unedited scaffold qualifies. A stock Swagger snippet inside
// a custom application does not tell us what other middleware owns /docs.
function application(source, projectName) {
  const current = lineEndings(template(app + ".ejs")).replaceAll("<%= projectName %>", projectName);
  const start = current.indexOf('  const fs = require("node:fs");');
  const end = current.indexOf("\n\n  // Dependencies every module receives.", start);
  if (start < 0 || end < 0) return null;
  const block = current.slice(start, end);
  const imports = 'const fs = require("node:fs");\nconst path = require("node:path");\n';
  const local = imports.replace(/^const /gm, "  const ");
  const mount = '  require("./core/service-links").mount(app, config, modules);\n';
  const json = '  app.get("/docs.json", (_req, res) => res.json(swaggerSpec));';
  const original = '  app.use("/docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));\n' + json;
  const themed = [
    "  const docsOptions = {",
    '    customCss: fs.readFileSync(path.join(__dirname, "docs/swagger.css"), "utf8"),',
    `    customSiteTitle: "${projectName} · API reference",`,
    "    swaggerOptions: { validatorUrl: null, deepLinking: true, filter: true },",
    "  };",
    '  app.use("/docs", swaggerUi.serveFiles(swaggerSpec, docsOptions), swaggerUi.setup(swaggerSpec, docsOptions));',
    json,
  ].join("\n");
  // The first MongoDB-only skeleton predates the database readiness helper.
  const mongo = current.replace("const { mongoose, ready }", "const { mongoose }")
    .replace("(ready ? ready() : mongoose.connection.readyState === 1)", "mongoose.connection.readyState === 1");
  for (const next of [current, mongo]) {
    const old = next.replace(mount, "");
    const previous = [next, old, old.replace(block, original), imports + old.replace(block, themed),
      imports + old.replace(local, "")];
    const probe = '  app.get("/ready", require("./core/db/readiness")(require("./db")));\n';
    const actual = lineEndings(source);
    // Match entire generated applications from before error negotiation.
    // Never remove or move an authored parser or error handler.
    const beforeProblems = previous.map((version) => version
      .replace('  const problemDetails = require("./core/utils/problemDetails")(config.app.apiPrefix, mongoose);\n', "")
      .replace("  app.use(problemDetails.respond);\n", "")
      .replace("  app.use(problemDetails.parserFailure);\n", ""));
    if ([...previous,...beforeProblems].some((version) => actual === version || actual === version.replace(probe, ""))) return next;
  }
  return null;
}

function regularDockerfile(root) {
  const info = fs.lstatSync(path.join(root, "Dockerfile"), { throwIfNoEntry: false });
  return info && info.isFile() && info.nlink === 1 && info.size <= 1024 * 1024;
}

// Change the container check only when the matching route will be installed.
// An absent Dockerfile is intentional. A customized probe belongs to its author.
function containerCheck(root, changes) {
  const regular = regularDockerfile(root);
  if (regular === undefined) return;
  if (!regular) return "manual";
  const name = "Dockerfile";
  const old = fs.readFileSync(path.join(root, name), "utf8");
  const current = lineEndings(template(name));
  if (current === lineEndings(old)) return "current";
  if (hashContent(old) !== legacyDocker) return "manual";
  const next = old.includes("\r\n") ? current.replaceAll("\n", "\r\n") : current;
  changes.push({ name, old, next });
  return "updated";
}

module.exports = function upgradeExplorer(root, projectName) {
  if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(projectName)) return manual("package.json");
  const blocked = unsafePath(root);
  if (blocked) return manual(blocked);
  // Inspect every destination before writing. A link, directory, or unrecognized
  // file leaves the entire explorer for manual review.
  const snapshot = new Map();
  for (const file of [app, ...entry, ...files]) {
    const location = path.join(root, file);
    snapshot.set(file, fs.existsSync(location) ? fs.readFileSync(location, "utf8") : null);
  }
  const updated = application(snapshot.get(app) || "", projectName);
  if (!updated) return manual(app);
  for (const file of entry) {
    const expected = template(file + ".ejs").replaceAll("<%= projectName %>", projectName);
    if (lineEndings(snapshot.get(file) || "") !== lineEndings(expected)) return manual(file);
  }
  const { authored } = readState(root);
  const changes = [];
  for (const file of [...files, app]) {
    const old = snapshot.get(file);
    const content = file === app ? updated : template(file);
    if (old !== null && lineEndings(old) === lineEndings(content)) continue;
    if (file !== app && old !== null && hashContent(old) !== authored[file]) return manual(file);
    const next = old?.includes("\r\n") ? lineEndings(content).replaceAll("\n", "\r\n") : content;
    changes.push({ name: file, old, next });
  }
  // Install the assets before their app and the readiness route before its
  // container probe. The guarded replacement rolls back the entire group.
  const container = containerCheck(root, changes);
  applyFileChanges(root, changes);
  return {
    container,
    status: changes.length ? "updated" : "current",
    files: changes.map(({ name }) => name),
    appHash: hashContent(updated),
  };
};
module.exports.unsafePath = unsafePath;
module.exports.regularDockerfile = regularDockerfile;
