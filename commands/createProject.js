const path = require("path");
const fs = require("fs");

const { renderDirectory, isGeneratedPath } = require("../utils/fs");
const { recordAuthored } = require("../utils/state");
const { UserError, assertSafeName } = require("../utils/project");
const { reportManifest } = require("../utils/report");
const { applyProjectConfig } = require("./applyProjectConfig");

/**
 * `kimepop create-project <name>`
 *
 * Emits a project that starts, connects to the chosen database, authenticates requests,
 * serves OpenAPI and auto-mounts every module — before a single module
 * exists.
 */
module.exports = async function createProject(projectName, options = {}) {
  if (!projectName) throw new UserError("Project name is required.");

  if (!/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(projectName)) {
    throw new UserError(
      `Project name "${projectName}" is invalid. Use letters, digits, dots, dashes and underscores, starting with a letter.`
    );
  }

  const projectDir = path.join(process.cwd(), projectName);

  if (fs.existsSync(projectDir) && !options.force) {
    throw new UserError(
      `Directory "${projectName}" already exists. Pass --force to write into it anyway.`
    );
  }

  const pkg = path.join(projectDir, "package.json");
  const previous = fs.existsSync(pkg) ? JSON.parse(fs.readFileSync(pkg, "utf8")).kimepop?.database || "mongodb" : null;
  let database = options.db ?? previous;
  if (database == null && process.stdin.isTTY && process.stdout.isTTY && !options.dryRun) {
    const terminal = require("node:readline/promises").createInterface({ input: process.stdin, output: process.stdout });
    try {
      database = await askDatabase(prompt => terminal.question(prompt));
    } finally { terminal.close(); }
  }
  database ??= "mongodb";
  if (!["mongodb", "postgres", "mysql", "sqlite"].includes(database)) {
    throw new UserError("Choose mongodb, postgres, mysql or sqlite.");
  }
  if (previous && previous !== database) throw new UserError("Changing databases requires a separate data migration.");
  const sql = database !== "mongodb";
  const manifest = { written: [], skipped: [], overwritten: [] };

  await renderDirectory(
    path.join(__dirname, "..", "templates", "project"),
    projectDir,
    { projectName, database, sql },
    { dryRun: options.dryRun, force: options.force, manifest, root: projectDir,
      ...(sql ? { ignore: ["node_modules", ".DS_Store", "env.example", "docker-compose.yml.ejs", "db.js.ejs"] } : {}) }
  );
  if (sql) {
    await renderDirectory(path.join(__dirname, "..", "templates", "sql"), projectDir,
      { projectName, database }, { dryRun: options.dryRun, force: options.force, manifest, root: projectDir });
  }

  // Hash the authored project files kimepop just wrote (AGENTS.md, the app
  // skeleton, ...) so a later kimepop can tell untouched ones from edited
  // ones (utils/state.js). templates/core below is framework code, not
  // authored work, so it is not recorded.
  if (!options.dryRun) {
    recordAuthored(
      projectDir,
      [...manifest.written, ...manifest.overwritten]
        .filter((rel) => !isGeneratedPath(rel))
        .map((rel) => [rel, fs.readFileSync(path.join(projectDir, rel), "utf8")]),
      { kimepopVersion: require("../package.json").version }
    );
  }

  await renderDirectory(
    path.join(__dirname, "..", "templates", "core"),
    path.join(projectDir, "src", "core"),
    {},
    { dryRun: options.dryRun, force: true, manifest, root: projectDir }
  );

  // Must run after both renders above: templates/core's checked-in
  // src/core/_generated/actorSnapshot.js is overwritten by the core render
  // (it lives under a `_generated` segment, so `renderDirectory` always
  // rewrites it), and this call is what re-derives it from kimepop.config.js
  // afterward. Moving it earlier would leave the zero-declaration default in
  // place. (docs/generated-vs-authored.md)
  await applyProjectConfig({ root: projectDir, dryRun: options.dryRun, manifest });

  reportManifest({
    title: `Project "${projectName}"`,
    manifest,
    dryRun: options.dryRun,
    next: [
      `cd ${projectName} && npm install`,
      "cp .env.example .env",
      sql ? "Set DATABASE_URL for " + database + " and run npm run migrate" : "docker compose up -d mongo mongo-init   (or point MONGO_URI at your own)",
      'kimepop add-module asset --fields "name:string!,category:enum(ICT,Furniture)!"',
      "npm run dev   then open http://localhost:3000/docs",
    ],
  });
};

async function askDatabase(question) {
  const answer = (await question("Database  1 MongoDB  2 PostgreSQL  3 MySQL  4 SQLite  [1] ")).trim().toLowerCase();
  const options = { "": "mongodb", 1: "mongodb", 2: "postgres", 3: "mysql", 4: "sqlite", postgresql: "postgres" };
  if (Object.hasOwn(options, answer)) return options[answer];
  if (Object.values(options).includes(answer)) return answer;
  throw new UserError("Choose mongodb, postgres, mysql or sqlite.");
}
module.exports.askDatabase = askDatabase;
