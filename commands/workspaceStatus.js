const { UserError } = require("../utils/project");
const workspace = require("../gui/service-workspace");

const databases = {
  postgres: "PostgreSQL",
  sqlite: "SQLite",
  mysql: "MySQL",
  mongodb: "MongoDB",
  sqlserver: "SQL Server",
  oracle: "Oracle",
};

function describe({ services, drift, architecture, contracts, implementations }) {
  const lines = [services.length === 1 ? "1 service" : services.length + " services"];
  for (const { name, runtime, database, port, identity, owns, changes } of services) {
    const title = [name, runtime === "go" ? "Go" : "Node.js", databases[database], "port " + port];
    if (identity) title.push("IAM");
    lines.push("", title.join(" · "), "  Modules  " + (owns.join(", ") || "—"));
    if (changes.added.length) lines.push("  Added    " + changes.added.join(", "));
    if (changes.removed.length) lines.push("  Removed  " + changes.removed.join(", "));
    if (changes.identityChanged) lines.push("  IAM ownership changed.");
  }
  lines.push(
    "",
    drift
      ? "Module ownership differs from services.json. Open the workspace and choose Review ownership."
      : "Module ownership matches services.json.",
  );
  if (architecture === "review-required")
    lines.push("Open Architecture to review the changes to service ownership.");
  else if (architecture === "not-saved") lines.push("No saved architecture.");
  else lines.push("Service ownership matches the saved architecture.");
  if (contracts) {
    lines.push("", "Architecture links (" + contracts.length + ")");
    const endpoint = (name, module) => module ? name + "/" + module : name;
    for (const link of contracts) {
      const from = endpoint(link.source, link.sourceModule);
      const to = endpoint(link.target, link.targetModule);
      const version = link.version ? " v" + link.version : "";
      lines.push(from + " → " + to + " · " + link.id + version + " · " + link.kind + " · " + link.status);
    }
  }
  if (implementations) {
    lines.push("", "Implementation links (" + implementations.length + ")");
    for (const row of implementations) {
      lines.push([row.id,[row.service,row.module].filter(Boolean).join("/"),row.kind,row.dependency,row.status].filter(Boolean).join(" · "));
      for(const f of row.files) lines.push("  "+f.path+" · "+f.status);
    }
  }
  return lines.join("\n");
}

module.exports = function workspaceStatus({ json, contracts, implementations }) {
  let report;
  try {
    report = workspace(process.cwd()).inventory({ contracts, implementations });
  } catch {
    // Parse and filesystem errors may contain source excerpts or local paths.
    if (contracts) throw new UserError(
      "Open Architecture at the workspace root. Check saved ownership, field mappings and each service’s integrations/contracts.json.",
    );
    throw new UserError(
      "Open the generated workspace root containing services.json. Check the listed service folders, runtimes, databases and static module definitions.",
    );
  }
  console.log(json ? JSON.stringify(report) : describe(report));
};
