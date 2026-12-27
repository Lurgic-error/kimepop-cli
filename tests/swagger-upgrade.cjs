const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { hashContent, readState, writeState } = require("../utils/state");

const assets = ["swagger.css", "swagger-interactions.js", "explorer.css", "explorer.js"];
const read = (root, file) => fs.readFileSync(path.join(root, file), "utf8");
const cli = (cwd, ...args) => execFileSync(process.execPath, [require.resolve("../bin/cli.js"), ...args],
  { cwd, encoding: "utf8", stdio: "pipe" });
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-explorer-upgrade-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "project-3.2.0");
  fs.cpSync(path.join(__dirname, "fixtures/project-3.2.0"), root, { recursive: true });
  return root;
}

test("preview and upgrade add a local explorer to the original app without changing its health check", (t) => {
  const root = fixture(t);
  const original = read(root, "src/app.js").replace(/\r?\n/g, "\r\n");
  fs.writeFileSync(path.join(root, "src/app.js"), original);
  const preview = cli(root, "upgrade", "--dry-run");
  assert.match(preview, /API explorer/);
  assert.match(preview, /src\/docs\/explorer\.js/);
  assert.equal(read(root, "src/app.js"), original);
  for (const file of assets) assert.ok(!fs.existsSync(path.join(root, "src/docs", file)));
  cli(root, "upgrade", "--allow-dirty");
  const app = read(root, "src/app.js");
  assert.match(app, /\/docs\/kimepop-explorer\.js/);
  assert.match(app, /database: mongoose\.connection\.readyState === 1/);
  assert.ok(!app.replaceAll("\r\n", "").includes("\n"));
  const state = readState(root);
  assert.equal(state.authored["src/app.js"], hashContent(app));
  for (const file of assets) {
    const name = "src/docs/" + file;
    assert.equal(read(root, name), read(path.join(__dirname, "../templates/project"), name));
    assert.equal(state.authored[name], hashContent(read(root, name)));
  }
  execFileSync(process.execPath, ["--check", "src/app.js"], { cwd: root });
  const again = cli(root, "upgrade", "--dry-run");
  assert.doesNotMatch(again, /src\/docs\/explorer\.js|src\/app\.js/);
  assert.equal(read(root, "src/app.js"), app);
});

test("upgrade recognizes the first local theme and refreshes only its unedited CSS", (t) => {
  const root = fixture(t);
  const app = read(root, "src/app.js")
    .replace('const { mongoose }', 'const { mongoose, ready }')
    .replace("database: mongoose.connection.readyState === 1", "database: (ready ? ready() : mongoose.connection.readyState === 1)")
    .replace('  app.use("/docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));', [
      "  const docsOptions = {",
      '    customCss: fs.readFileSync(path.join(__dirname, "docs/swagger.css"), "utf8"),',
      '    customSiteTitle: "project-3.2.0 · API reference",',
      "    swaggerOptions: { validatorUrl: null, deepLinking: true, filter: true },",
      "  };",
      '  app.use("/docs", swaggerUi.serveFiles(swaggerSpec, docsOptions), swaggerUi.setup(swaggerSpec, docsOptions));',
    ].join("\n"));
  const before = 'const fs = require("node:fs");\nconst path = require("node:path");\n' + app;
  const css = "/* Previous local stylesheet */\n";
  fs.writeFileSync(path.join(root, "src/app.js"), before);
  fs.writeFileSync(path.join(root, "src/docs/swagger.css"), css);
  const state = readState(root);
  state.authored["src/app.js"] = hashContent(before);
  state.authored["src/docs/swagger.css"] = hashContent(css);
  writeState(root, state);
  cli(root, "upgrade", "--allow-dirty");
  const upgraded = read(root, "src/app.js");
  assert.match(upgraded, /\/docs\/kimepop-explorer\.js/);
  assert.match(upgraded, /ready \? ready\(\)/);
  assert.equal(upgraded.match(/const fs =/g).length, 1);
  assert.notEqual(read(root, "src/docs/swagger.css"), css);
});

test("upgrade recognizes an explorer generated before its file imports moved into createApp", (t) => {
  const root = fixture(t);
  const source = read(path.join(__dirname, "../templates/project"), "src/app.js.ejs")
    .replaceAll("<%= projectName %>", "project-3.2.0")
    .replace('  require("./core/service-links").mount(app, config, modules);\n', "")
    .replace(/^ *const (?:fs|path) = require\("node:(?:fs|path)"\);\n/gm, "");
  const imports = 'const fs = require("node:fs");\nconst path = require("node:path");\n';
  fs.writeFileSync(path.join(root, "src/app.js"), imports + source);
  cli(root, "upgrade", "--allow-dirty");
  const updated = read(root, "src/app.js");
  assert.equal(updated.match(/const fs =/g).length, 1);
  assert.ok(updated.indexOf("const fs =") > updated.indexOf("function createApp()"));
  assert.match(updated, /\/docs\/kimepop-explorer\.js/);
  assert.match(updated, /service-links/);
});

for (const file of ["src/app.js", "src/docs/swagger.css", "src/docs/index.js", "src/docs/swagger.config.js"]) {
  test("upgrade keeps the original explorer intact when the developer edited " + file, (t) => {
    const root = fixture(t);
    const original = read(root, "src/app.js");
    fs.appendFileSync(path.join(root, file), "\n/* Owned by this application */\n");
    const before = read(root, file);
    const report = cli(root, "upgrade", "--allow-dirty");
    assert.ok(report.includes("API explorer") && report.includes("manual") && report.includes(file));
    assert.equal(read(root, file), before);
    if (file !== "src/app.js") assert.equal(read(root, "src/app.js"), original);
    assert.ok(!fs.existsSync(path.join(root, "src/docs/explorer.js")));
  });
}

test("the earlier docs codemod and explorer upgrade both leave linked loaders untouched", (t) => {
  const root = fixture(t);
  const name = "src/docs/index.js";
  const original = read(root, name);
  fs.renameSync(path.join(root, name), path.join(root, "src/docs/owned.js"));
  fs.symlinkSync("owned.js", path.join(root, name));
  const report = cli(root, "upgrade", "--allow-dirty");
  assert.equal(read(root, name), original);
  assert.ok(report.includes("manual") && report.includes(name));
  assert.ok(!fs.existsSync(path.join(root, "src/docs/explorer.js")));
});

for (const fault of ["concurrent edit", "failed app write"]) {
  test("a " + fault + " rolls back installed assets without overwriting other work", (t) => {
    const root = fixture(t);
    const original = read(root, "src/app.js");
    for (const file of ["index.js", "swagger.config.js"]) {
      const template = read(path.join(__dirname, "../templates/project/src/docs"), file + ".ejs");
      fs.writeFileSync(path.join(root, "src/docs", file), template.replace("<%= projectName %>", "project-3.2.0"));
    }
    const rename = fs.renameSync;
    const competing = path.join(root, "src/docs/explorer.css");
    t.mock.method(fs, "renameSync", (temp, dest) => {
      if (fault === "failed app write" && dest === path.join(root, "src/app.js")) throw Error("Write refused");
      rename(temp, dest);
      if (fault === "concurrent edit" && dest === path.join(root, "src/docs/swagger.css")) {
        fs.writeFileSync(competing, "/* Developer change */\n");
      }
    });
    const upgrade = require("../commands/upgradeExplorer");
    assert.throws(() => upgrade(root, "project-3.2.0"), /Concurrent edit|Write refused/);
    assert.equal(read(root, "src/app.js"), original);
    assert.ok(!fs.existsSync(path.join(root, "src/docs/swagger.css")));
    assert.ok(!fs.existsSync(path.join(root, "src/docs/explorer.js")));
    assert.ok(!fs.existsSync(path.join(root, "src/docs/swagger-interactions.js")));
    if (fault === "concurrent edit") assert.equal(fs.readFileSync(competing, "utf8"), "/* Developer change */\n");
    else assert.ok(!fs.existsSync(competing));
  });
}
