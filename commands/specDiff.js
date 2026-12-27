const path = require("node:path");
const { read, parse } = require("./declarationFile");
const { UserError, resolveProject, junctionTarget, findSpecFile } = require("../utils/project");
const { normalizeSpec } = require("../utils/spec");
const { staticNodeSpec } = require("../gui/source-inspector");
const { compareSpecs } = require("../gui/web/spec-diff.mjs");

module.exports = function specDiff(input, file) {
  const project = resolveProject();
  const root = project.root;
  if (
    typeof input !== "string" ||
    input.length > 1024 ||
    !/^[A-Za-z][A-Za-z0-9]*(?:[./][A-Za-z][A-Za-z0-9]*)*$/.test(input)
  )
    throw new UserError("Select a module by name or a nested module such as claim/line.");
  const modulePath = input.replaceAll(".", "/");
  let previous, current;
  try {
    const rel = file.replace(/^\.\//, "");
    if (
      !rel.endsWith(".json") ||
      rel.includes("\\") ||
      rel.includes(":") ||
      rel.split("/").some((part) => !part || part.startsWith("."))
    )
      throw Error();
    previous = parse(read(root, path.join(root, rel)));
    normalizeSpec(structuredClone(previous), { modulePath });
  } catch {
    throw new UserError(
      "Choose a valid JSON specification up to 1 MiB inside the project. Use a project-relative path without file links.",
    );
  }
  try {
    const dir = junctionTarget(project, modulePath);
    const source = staticNodeSpec(read(root, findSpecFile(dir)));
    current = parse(source.json);
    normalizeSpec(structuredClone(current), { modulePath });
  } catch {
    throw new UserError(
      "Select one saved local module with a valid static module.exports JSON declaration up to 1 MiB.",
    );
  }
  let report;
  try {
    report = compareSpecs(modulePath, previous, current);
  } catch {
    throw new UserError("Check that the baseline and saved specification name the selected module.");
  }
  console.log(JSON.stringify(report));
  if (!report.compatible) throw new UserError("Specification changes require compatibility review.");
};
