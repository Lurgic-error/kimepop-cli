// Bind an issuer to an existing isolated consumer deployment. A service
// name is never an address. Never enumerate other projects to the browser.
const { timingSafeEqual } = require("node:crypto");
const { digest } = require("./settings");
const permissions = require("../utils/consumerPermissions");
const { UserError } = require("../utils/project");

function canIssue(root, design) {
  return (
    !design.enterprise &&
    ["node", "go"].includes(design.runtime) &&
    ["sqlite", "postgres", "mysql", "mongodb"].includes(
      design.runtime === "go" ? design.database : design.nodeDatabase,
    ) &&
    ["users", "roles", "sessions"].every((name) =>
      design.modules.some((m) => m.name === name && m.domain === "iam"),
    ) &&
    permissions(root).length > 0
  );
}

function covers(root, provider, consumer, safeFile) {
  if (consumer.iam || consumer.staleFieldPolicy || consumer.staleReviewPolicy) return false;
  const required = new Set(
    consumer.routes.filter((r) => !r.synthetic && r.permission).map((r) => r.permission),
  );
  for (const grant of [...(consumer.fieldGrants || []), ...(consumer.reviewGrants || [])]) {
    if (!permissions.allowed(grant)) return false;
    required.add(grant);
  }
  const declared = new Set(permissions(root));
  let registry;
  if (provider === "go") {
    registry = JSON.parse(safeFile(root, "internal/modules/roles/permissions.json"));
  } else {
    // Generated JSON literal only. A consumer cannot execute an issuer's code.
    const source = safeFile(root, "src/modules/roles/_generated/permissions.registry.js");
    const match = source.match(/^const ALL_PERMISSIONS = Object\.freeze\((\[[^\n]+\])\);$/m);
    if (!match) return false;
    registry = JSON.parse(match[1]);
  }
  return (
    required.size > 0 &&
    Array.isArray(registry) &&
    [...required].every((p) => declared.has(p) && registry.includes(p))
  );
}

function binding(root, design, deployment) {
  if (
    !deployment ||
    deployment.status !== "complete" ||
    deployment.runtime !== design.runtime ||
    deployment.service !== design.name
  )
    return null;
  return digest([
    "consumer",
    root,
    design.name,
    design.runtime,
    deployment.tenant,
    deployment.purpose,
    deployment.id,
  ]);
}

function linked(root, design, deployment, issuer) {
  if (!deployment && !issuer) return true;
  return Boolean(
    issuer?.consumerBinding &&
      issuer.status === "complete" &&
      issuer.consumerService === design.name &&
      issuer.consumerBinding === binding(root, design, deployment),
  );
}

function match(instances, safeFile, catalogue, root, provider, input) {
  const { consumerService, secret, tenant, purpose } = input;
  if (consumerService === undefined || consumerService === "") return {};
  if (
    !canIssue(root, provider) ||
    typeof consumerService !== "string" ||
    !/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(consumerService) ||
    consumerService === provider.name
  )
    throw new UserError(
      "Choose an IAM project with a consumer permission catalog and enter a different service name.",
    );
  const issuer = "urn:kimepop:" + tenant + ":issuer";
  const audience = "urn:kimepop:" + tenant + ":service:" + consumerService;
  const eligible = new Set();
  for (const peer of instances) {
    try {
      if (peer.root === root || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(peer.origin())) continue;
      const { design, deployment } = peer.read({ recordAccess: true });
      const id = binding(peer.root, design, deployment);
      if (
        !id ||
        design.enterprise ||
        design.name !== consumerService ||
        deployment.tenant !== tenant ||
        deployment.purpose !== purpose ||
        deployment.consumerBinding ||
        !["go", "node"].includes(design.runtime)
      )
        continue;
      const values = peer.env();
      if (
        values.KIMEPOP_TENANT_MODE !== "isolated" ||
        values.AUTH_MODE !== "jwt" ||
        values.TENANT_ID !== tenant ||
        values.SERVICE_PURPOSE !== purpose ||
        values.JWT_ISSUER !== issuer ||
        values.JWT_AUDIENCE !== audience
      )
        continue;
      const a = Buffer.from(secret),
        b = Buffer.from(values.JWT_SECRET || "");
      if (a.length !== b.length || !timingSafeEqual(a, b)) continue;
      const consumer = catalogue(peer.root, design, values.API_PREFIX || "/api/v1");
      if (covers(root, provider.runtime, consumer, safeFile)) eligible.add(id);
    } catch {
      // A malformed, unavailable or mismatched peer never becomes a candidate.
    }
  }
  if (eligible.size !== 1)
    throw new UserError(
      "Start one matching tenant service in this console. Check the name, purpose, key and permission catalog.",
    );
  return { consumerService, consumerBinding: [...eligible][0] };
}
module.exports = { canIssue, covers, match, linked };
