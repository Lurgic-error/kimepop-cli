// A request scenario runs the selected module on a fresh SQLite database.
// Never change the runtime driver, an edited manifest or any lockfile.
const fs = require("node:fs");
const path = require("node:path");
const { UserError } = require("./project");
const driver = "better-sqlite3";
const range = "^12.4.1"; // same as the generated SQLite service
const locks = [
  "npm-shrinkwrap.json",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
];
const requested = (spec) => !!spec?.scenarios?.some((s) => s.requests?.length);

function dependency(root) {
  const file = path.join(root, "package.json");
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile())
    throw new UserError("Review the service package.json before enabling HTTP scenarios.");
  const original = fs.readFileSync(file, "utf8");
  const pkg = JSON.parse(original);
  const database = pkg.kimepop?.database;
  if (!["postgres", "sqlite"].includes(database))
    throw new UserError("HTTP scenarios require a SQLite or PostgreSQL service.");
  if (pkg.dependencies?.[driver]) return;
  if (database === "sqlite")
    throw new UserError("Restore the SQLite service dependency before enabling HTTP scenarios.");
  if (pkg.devDependencies?.[driver]) return;
  if (
    locks.some((name) => fs.lstatSync(path.join(root, name), { throwIfNoEntry: false })) ||
    !require("./state").isUntouched(root, "package.json", original)
  ) {
    throw new UserError(
      "HTTP scenarios use private SQLite. Review and run npm install --save-dev " +
        driver +
        "@" +
        range +
        " in the PostgreSQL service, then reopen the project. Package files were not changed.",
    );
  }
  (pkg.devDependencies ??= {})[driver] = range;
  return { original, file, next: JSON.stringify(pkg, null, 2) + "\n" };
}

function checkScope(spec) {
  if (!requested(spec)) return;
  if (
    spec.parentField ||
    spec.modulePath?.includes("/") ||
    spec.domain === "iam" ||
    spec.iam ||
    spec.scenarios.some((s) =>
      s.requests?.some((r) => spec.customActions.find((a) => a.name === r.command)?.uses?.length),
    )
  )
    throw new UserError("Choose a top-level business module and a local record command for HTTP scenarios.");
}

function plan(root, modules) {
  const enabled = modules.filter(requested);
  if (!enabled.length) return;
  for (const spec of enabled) checkScope(spec);
  return dependency(root);
}

module.exports = { dependency, requested, checkScope, plan };
