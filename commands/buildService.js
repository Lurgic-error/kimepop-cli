// Private stdin worker for one fresh service. Never run this against a
// checkout. Staging also ensures a bad reference cannot leave a half-project.
const fs = require("node:fs");
const path = require("node:path");
const { UserError, resolveModule, resolveProject, resolveSpec } = require("../utils/project");
const { serializeSpec } = require("../utils/spec");
const valid = require("../gui/generation-input");
const declaration = require("./moduleDeclaration");
const createProject = require("./createProject");
const generateCommand = require("./generateCommand");

async function readPlan() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) > 16 << 20) throw new UserError("Service plan exceeds 16 MiB.");
    chunks.push(chunk);
  }
  let d;
  try {
    d = JSON.parse(Buffer.concat(chunks));
  } catch {
    throw new UserError("Invalid service plan.");
  }
  if (d?.runtime !== "node" || d.iam || !(await valid(d)) ||
      d.modules.some((m) => m.service && m.service !== d.name)) throw new UserError("Invalid service plan.");
  return d;
}

module.exports = async function buildService() {
  const d = await readPlan();
  const cwd = process.cwd(), target = path.join(cwd, d.name);
  const ensureAbsent = () => {
    if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new UserError("Service already exists.");
  };
  ensureAbsent();
  const tmp = fs.mkdtempSync(path.join(cwd, ".kimepop-service-"));
  try {
    process.chdir(tmp);
    await createProject(d.name, { db: d.database });
    process.chdir(path.join(tmp, d.name));
    const project = resolveProject();
    const parents = new Map(), routes = new Set();
    // Stage canonical spec files first. generateCommand below resolves
    // references against the complete graph, including reverse guards.
    for (const m of d.modules) {
      const { moduleDir } = resolveModule(m.name, project);
      const parentPath = path.posix.dirname(m.name);
      const parent = parents.get(parentPath);
      if (parentPath !== "." && !parent) throw new UserError("Missing parent module.");
      const rawSpec = await declaration(project, m.name, {
        domain: m.domain,
        fields: m.fields,
        statuses: m.statuses,
        singular: m.singular,
        plural: m.plural,
        fieldOptions: JSON.stringify(m.options),
        moduleOptions: JSON.stringify(m.behavior),
      }, null, parent);
      const spec = resolveSpec({ moduleDir, rawSpec, project, resolveRefs: false, resolveUses: false });
      const route = spec.routePath.toLowerCase().replace(/^\/+|\/+$/g, "");
      if (routes.has(route)) throw new UserError("Duplicate module route.");
      routes.add(route);
      parents.set(m.name, spec);
      fs.mkdirSync(moduleDir, { recursive: true });
      fs.writeFileSync(path.join(moduleDir, spec.naming.camelSingular + ".spec.js"),
        serializeSpec(spec, { modulePath: m.name }), { flag: "wx" });
    }
    if (d.modules.length) await generateCommand(undefined, { quiet: true, fresh: true });
    process.chdir(cwd);
    ensureAbsent();
    fs.renameSync(path.join(tmp, d.name), target);
  } finally {
    process.chdir(cwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};

