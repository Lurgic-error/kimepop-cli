// Resolve exactly one previously provisioned tenant on this host. An archive
// may move between hosts. Deployment IDs, connection strings, signing keys
// and operational leases always stay local.
const fs = require("node:fs");
const path = require("node:path");
const settings = require("./settings");
const tenants = require("./tenant-deployments");
const { schemaName } = require("./tenant-storage");
const { digest } = settings;
const required = ["root", "service", "driver", "tenant", "audience", "purpose", "operation", "deployment"];

function endpoint(uri, fail) {
  if (
    !/^postgres:\/\/[a-z][a-z0-9_]{0,62}:[a-zA-Z0-9._~-]{16,256}@127\.0\.0\.1:[1-9][0-9]{3,4}\/[a-z][a-z0-9_]{0,62}\?sslmode=(disable|verify-full)$/.test(
      uri,
    )
  )
    fail();
  const c = require("./database").details("postgres", uri, ".", "node");
  if (c.port < 1024 || c.port > 65535 || c.user.startsWith("pg_")) fail();
  return c;
}

module.exports = function nodeProfile(
  { root, read, stateDir, settings: parent },
  { design, revision, p, file },
  { folder, regular, localName, outside, validateTransfer, fail },
) {
  const explicit = Object.hasOwn(p, "stagingFieldFingerprint");
  if (explicit && (p.operation !== "tenant-import" || !/^[0-9a-f]{64}$/.test(p.stagingFieldFingerprint)))
    fail();
  const restore = validateTransfer(p, file, explicit ? [...required, "stagingFieldFingerprint"] : required);
  const { service, tenant, audience, purpose, driver, operation, archive, deployment, destination } = p;
  if (
    root !== p.root ||
    service !== design.name ||
    !localName(service) ||
    driver !== design.nodeDatabase ||
    !tenants.ready(root, design) ||
    design.modules.some((m) => m.domain === "iam") ||
    !outside(file, stateDir) ||
    !outside(archive, stateDir)
  )
    fail();
  const dir = tenants.directory(stateDir, deployment);
  const record = tenants.readDeployment(stateDir, deployment);
  const claim = path.join(path.dirname(dir), digest(tenant.toLowerCase()) + ".claim");
  const identities = [
    folder(stateDir, root),
    folder(dir, root),
    regular(claim),
    regular(path.join(dir, "deployment.json")),
    folder(path.dirname(archive), root),
  ];
  if (
    fs.readFileSync(claim, "utf8") !== deployment ||
    record.status !== "complete" ||
    record.runtime !== "node" ||
    record.consumerBinding ||
    record.consumerService ||
    record.service !== service ||
    record.driver !== driver ||
    record.tenant !== tenant ||
    record.audience !== audience ||
    record.purpose !== purpose ||
    record.issuer !== "urn:kimepop:" + tenant + ":issuer" ||
    audience !== "urn:kimepop:" + tenant + ":service:" + service
  )
    fail();
  const tenantSettings = settings({ root, read, stateDir: dir, deployment: record });
  regular(path.join(dir, "settings.json"));
  const config = tenantSettings.config();
  const env = tenantSettings.migrationEnvironment();
  const source = env.DATABASE_URL;
  if (
    tenantSettings.oidcStatus() ||
    config.profiles.length !== 1 ||
    env.KIMEPOP_TENANT_MODE !== "isolated" ||
    (explicit && !env.KIMEPOP_FIELD_KEY) ||
    env.DB_DRIVER !== driver ||
    !env.JWT_SECRET ||
    [env.JWT_SECRET, env.JWT_REFRESH_SECRET, env.ENCRYPTION_KEY, env.KIMEPOP_FIELD_KEY].includes(p.key)
  )
    fail();
  if (restore) identities.push(regular(archive));
  let active, copy, description;
  if (driver === "sqlite") {
    if (source !== path.join(dir, "service.db") || record.database !== "service.db") fail();
    identities.push(regular(source));
    active = { file: source };
    if (restore) {
      if (
        !outside(destination, stateDir) ||
        !localName(path.basename(destination)) ||
        !/\.(?:db|sqlite3?)$/.test(destination) ||
        path.basename(destination) === record.database ||
        [archive, file].some((name) => path.dirname(name) === path.dirname(destination))
      )
        fail();
      identities.push(folder(path.dirname(destination), root), regular(destination));
      copy = { file: destination };
    }
    description = {
      database: path.basename(destination || source),
      ...(restore && { active: record.database }),
    };
  } else {
    active = endpoint(source, fail);
    if (record.database !== active.database || record.schema !== schemaName(record)) fail();
    if (restore) {
      copy = endpoint(destination, fail);
      if (
        copy.port !== active.port ||
        copy.params.get("sslmode") !== active.params.get("sslmode") ||
        copy.user === active.user ||
        copy.database === active.database
      )
        fail();
    }
    const label = (c) => c.database + "/" + record.schema;
    description = {
      database: label(copy || active),
      port: active.port,
      ...(restore && { active: label(active) }),
    };
  }
  // Never let an operator designate a known project connection as an
  // offline restore. Tenant SQLite files are confined to the console home.
  if (restore) {
    const matches = (uri) => {
      if (!uri) return false;
      const c = require("./database").details(driver, uri, root, "node");
      return copy.file ? copy.file === c.file : copy.database === c.database && copy.port === c.port;
    };
    if (
      parent.config().profiles.some((c) => c.driver === driver && matches(c.uri)) ||
      matches(parent.migrationEnvironment().DATABASE_URL)
    )
      fail();
  }
  const stat = fs.statSync(root);
  const profile = digest([stat.dev, stat.ino, p, identities, config.binding.scope]);
  return {
    summary: {
      runtime: "node",
      action: operation,
      service,
      driver,
      tenant,
      audience,
      purpose,
      issuer: record.issuer,
      ...description,
      archive: path.basename(archive),
      ...(explicit && { separateFieldKey: true }),
    },
    profile,
    revision: digest([profile, config, parent.snapshot().revision, revision]),
    source: revision,
    archive,
    node: {
      root,
      dir,
      record,
      active,
      copy,
      key: p.key,
      fieldKey: env.KIMEPOP_FIELD_KEY,
      stagingFieldFingerprint: p.stagingFieldFingerprint,
    },
  };
};
